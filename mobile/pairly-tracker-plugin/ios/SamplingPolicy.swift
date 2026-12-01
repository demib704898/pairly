import Foundation
import CoreLocation
import UIKit

/// Sampling policy, kept free of CoreLocation so it can be tested on its own.
///
/// This is the Swift twin of `android/.../Sampler.java`. The rules are the same
/// on purpose: a fix that is 500 m wrong is just as wrong whichever phone
/// produced it, and both platforms must agree on what "stationary" means or the
/// shared server-side narration will behave differently per OS.
public struct SamplingPolicy {

    /// Reject fixes worse than this; they would drag the map into the wrong block.
    public static let maxAccuracyMeters: Double = 200
    /// Two fixes implying more than this are a GPS/network handoff, not travel.
    public static let maxPlausibleSpeed: Double = 90      // m/s
    /// Inside this radius the phone is parked.
    public static let stationaryRadiusMeters: Double = 25
    /// While parked, still emit one point this often so the phone reads alive.
    public static let stationaryHeartbeat: TimeInterval = 5 * 60

    public struct Sample {
        public let latitude: Double
        public let longitude: Double
        public let accuracy: Double
        public let timestamp: Date
        public init(latitude: Double, longitude: Double, accuracy: Double, timestamp: Date) {
            self.latitude = latitude
            self.longitude = longitude
            self.accuracy = accuracy
            self.timestamp = timestamp
        }
    }

    public struct Decision: Equatable {
        public let accept: Bool
        public let stationary: Bool
        public init(accept: Bool, stationary: Bool) {
            self.accept = accept
            self.stationary = stationary
        }
        public static let drop = Decision(accept: false, stationary: false)
        public static let moving = Decision(accept: true, stationary: false)
        public static let still = Decision(accept: true, stationary: true)
    }

    private var hasLast = false
    private var last: CLLocationCoordinate2D?
    private var lastTimestamp: Date?
    private var lastStationaryTimestamp: Date?

    public init() {}

    public mutating func decide(_ sample: Sample) -> Decision {
        // 1. Reject nonsense before it can poison the reference point.
        guard sample.accuracy <= Self.maxAccuracyMeters,
              sample.accuracy >= 0,
              sample.latitude >= -90, sample.latitude <= 90,
              sample.longitude >= -180, sample.longitude <= 180
        else { return .drop }

        let current = CLLocationCoordinate2D(latitude: sample.latitude, longitude: sample.longitude)

        guard let previous = last, let previousTimestamp = lastTimestamp else {
            adopt(current, at: sample.timestamp)
            return .moving
        }

        let distance = Self.distanceMeters(previous, current)
        let elapsed = max(1, sample.timestamp.timeIntervalSince(previousTimestamp))
        let impliedSpeed = distance / elapsed

        // 2. Handoff jump: keep the newer fix (usually the better one) but do
        //    not treat the gap as travelled distance.
        if impliedSpeed > Self.maxPlausibleSpeed {
            adopt(current, at: sample.timestamp)
            return .moving
        }

        // 3. Parked: coalesce to a heartbeat.
        if distance < Self.stationaryRadiusMeters {
            // Advance the position and time, but NOT lastStationaryTimestamp:
            // that records when a heartbeat was actually emitted, not when the
            // phone last moved. Overwriting it on every dropped fix would push
            // the heartbeat out forever and a parked phone would go silent.
            last = current
            lastTimestamp = sample.timestamp
            if let lastBeat = lastStationaryTimestamp,
               sample.timestamp.timeIntervalSince(lastBeat) < Self.stationaryHeartbeat {
                return .drop
            }
            lastStationaryTimestamp = sample.timestamp
            return .still
        }

        adopt(current, at: sample.timestamp)
        return .moving
    }

    public mutating func reset() {
        hasLast = false
        last = nil
        lastTimestamp = nil
        lastStationaryTimestamp = nil
    }

    private mutating func adopt(_ coordinate: CLLocationCoordinate2D, at date: Date) {
        hasLast = true
        last = coordinate
        lastTimestamp = date
        lastStationaryTimestamp = date
    }

    public static func distanceMeters(_ a: CLLocationCoordinate2D, _ b: CLLocationCoordinate2D) -> Double {
        let earthRadius = 6_371_000.0
        let dLat = (b.latitude - a.latitude) * .pi / 180
        let dLon = (b.longitude - a.longitude) * .pi / 180
        let lat1 = a.latitude * .pi / 180
        let lat2 = b.latitude * .pi / 180
        let h = sin(dLat / 2) * sin(dLat / 2) + cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        return 2 * earthRadius * asin(min(1, sqrt(h)))
    }
}
