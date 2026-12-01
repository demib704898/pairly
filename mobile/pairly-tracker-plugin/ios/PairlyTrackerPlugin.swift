import Foundation
import CoreLocation
import UIKit
// Capacitor's plugin base classes live in the Capacitor module. Without this
// import every CAP* type is "not in scope" and the plugin does not compile.
import Capacitor

/// Background location tracking for iOS.
///
/// Why this is native rather than JavaScript: iOS only keeps delivering
/// location updates with the app suspended if the app declares the `location`
/// background mode **and** holds a CoreLocation authorization of `always`, and
/// the updates must be requested by a `CLLocationManager` that the system can
/// wake the process for. WebKit gives no access to any of that, so the shell
/// (Capacitor) has to hand off to this plugin.
///
/// Battery reality on iOS: `startUpdatingLocation` alone drains quickly. The
/// standard presence-app strategy is used here:
///
///  1. `allowsBackgroundLocationUpdates` + `pausesLocationUpdatesAutomatically
///     = false` keeps the app awake while moving,
///  2. `distanceFilter` plus the shared `SamplingPolicy` keeps the point rate
///     proportional to movement,
///  3. when the policy says the user has stopped for a while, we drop back to
///     `startMonitoringSignificantLocationChanges` and let the OS idle, then
///     re-arm full updates on the next significant move or region entry.
@objc(PairlyTrackerPlugin)
public class PairlyTrackerPlugin: CAPPlugin, CAPBridgedPlugin {

    public let identifier = "PairlyTrackerPlugin"
    public let jsName = "PairlyTracker"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAlwaysAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStoredSession", returnType: CAPPluginReturnPromise)
    ]

    private let manager = CLLocationManager()
    private var policy = SamplingPolicy()
    private var spool: PointSpool!
    private var uploader: UploadQueue!
    private var apiBase = "http://127.0.0.1:8787"
    private var sessionId: String?

    private var isTracking = false
    private var lastMovementAt = Date()
    private var usingSignificantChanges = false

    // MARK: - Lifecycle

    override public func load() {
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = 15
        manager.allowsBackgroundLocationUpdates = true
        manager.pausesLocationUpdatesAutomatically = false
        manager.showsBackgroundLocationIndicator = true

        spool = PointSpool()
        uploader = UploadQueue(spool: spool)

        let defaults = UserDefaults.standard
        apiBase = defaults.string(forKey: "pairly.apiBase") ?? apiBase
        sessionId = defaults.string(forKey: "pairly.sessionId")

        // If the app was relaunched by the system for a location event, the
        // running state has to be restored from disk, not from memory.
        if defaults.bool(forKey: "pairly.tracking") {
            startEngine()
        }
    }

    // MARK: - JS API

    @objc public func configure(_ call: CAPPluginCall) {
        if let base = call.getString("apiBase") { apiBase = base }
        if let sid = call.getString("sessionId") { sessionId = sid }
        let defaults = UserDefaults.standard
        defaults.set(apiBase, forKey: "pairly.apiBase")
        if let sid = sessionId { defaults.set(sid, forKey: "pairly.sessionId") }
        uploader.configure(apiBase: apiBase, sessionId: sessionId)
        call.resolve()
    }

    /// Return the session persisted in UserDefaults so the WebView can restore
    /// a login after a reinstall. UserDefaults survives app replacement (the
    /// WKWebView localStorage does not), so this is the durable copy.
    @objc public func getStoredSession(_ call: CAPPluginCall) {
        let defaults = UserDefaults.standard
        call.resolve([
            "apiBase": defaults.string(forKey: "pairly.apiBase") ?? "",
            "sessionId": defaults.string(forKey: "pairly.sessionId") ?? "",
        ])
    }

    @objc public func requestAlwaysAuthorization(_ call: CAPPluginCall) {
        // iOS only shows the "Always" prompt after "When In Use" has been
        // granted, and sometimes only after a second call. Ask in that order
        // rather than jumping straight to requestAlwaysAuthorization.
        let status = manager.authorizationStatus
        switch status {
        case .notDetermined:
            manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse:
            manager.requestAlwaysAuthorization()
        default:
            break
        }
        call.resolve(["status": authorizationString(status)])
    }

    @objc public func start(_ call: CAPPluginCall) {
        guard manager.authorizationStatus == .authorizedAlways else {
            call.reject("background_location_denied",
                        "iOS needs \"Always\" authorization for background tracking. Open Settings and choose Always.",
                        nil,
                        ["status": authorizationString(manager.authorizationStatus)])
            return
        }
        startEngine()
        call.resolve(["tracking": true])
    }

    @objc public func stop(_ call: CAPPluginCall) {
        stopEngine()
        call.resolve(["tracking": false])
    }

    @objc public func getStatus(_ call: CAPPluginCall) {
        call.resolve([
            "tracking": isTracking,
            "authorization": authorizationString(manager.authorizationStatus),
            "pending": spool.count(),
            "significantOnly": usingSignificantChanges
        ])
    }

    // MARK: - Engine

    private func startEngine() {
        guard !isTracking else { return }
        isTracking = true
        UserDefaults.standard.set(true, forKey: "pairly.tracking")
        manager.startUpdatingLocation()
        uploader.start()
        lastMovementAt = Date()
    }

    private func stopEngine() {
        isTracking = false
        UserDefaults.standard.set(false, forKey: "pairly.tracking")
        manager.stopUpdatingLocation()
        manager.stopMonitoringSignificantLocationChanges()
        uploader.stop()
    }

    /// Full-power updates while moving, cheap wakeups once the user settles.
    private func reevaluatePowerMode() {
        let stillFor = Date().timeIntervalSince(lastMovementAt)
        if stillFor > 10 * 60, !usingSignificantChanges {
            manager.stopUpdatingLocation()
            manager.startMonitoringSignificantLocationChanges()
            usingSignificantChanges = true
        } else if stillFor <= 60, usingSignificantChanges {
            manager.stopMonitoringSignificantLocationChanges()
            manager.startUpdatingLocation()
            usingSignificantChanges = false
        }
    }

    private func handle(_ locations: [CLLocation]) {
        for location in locations {
            guard location.horizontalAccuracy >= 0 else { continue }
            let sample = SamplingPolicy.Sample(
                latitude: location.coordinate.latitude,
                longitude: location.coordinate.longitude,
                accuracy: location.horizontalAccuracy,
                timestamp: location.timestamp)

            let decision = policy.decide(sample)
            guard decision.accept else { continue }

            if !decision.stationary { lastMovementAt = Date() }
            reevaluatePowerMode()

            spool.append(SpooledPoint(
                latitude: location.coordinate.latitude,
                longitude: location.coordinate.longitude,
                accuracy: location.horizontalAccuracy,
                speed: location.speed >= 0 ? location.speed : nil,
                timestamp: location.timestamp))
        }
        uploader.flushSoon()
    }

    private func authorizationString(_ status: CLAuthorizationStatus) -> String {
        switch status {
        case .notDetermined: return "not_determined"
        case .restricted: return "restricted"
        case .denied: return "denied"
        case .authorizedWhenInUse: return "when_in_use"
        case .authorizedAlways: return "always"
        @unknown default: return "unknown"
        }
    }
}

// MARK: - CLLocationManagerDelegate

extension PairlyTrackerPlugin: CLLocationManagerDelegate {

    public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        handle(locations)
    }

    public func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        guard let clError = error as? CLError else { return }
        if clError.code == .denied {
            stopEngine()
            notifyListeners("trackingStopped", data: ["reason": "denied"])
        }
    }

    public func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = authorizationString(manager.authorizationStatus)
        notifyListeners("authorizationChanged", data: ["status": status])
        if manager.authorizationStatus == .authorizedAlways && UserDefaults.standard.bool(forKey: "pairly.tracking") {
            startEngine()
        }
    }
}
