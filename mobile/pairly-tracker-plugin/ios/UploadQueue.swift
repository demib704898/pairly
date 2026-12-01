import Foundation

/// Batched, acknowledged upload of spooled points.
///
/// Contract with the server (`POST /api/locations`):
///   - body:  {"points":[{lat,lng,accuracy,ts}, ...]}
///   - 2xx:   those points may be dropped from the spool
///   - 401:   session is gone; keep the spool and surface it to the UI
///   - other: keep the spool, retry later with backoff
///
/// This is what makes the app honest across a dead zone: points are only
/// discarded once the server has actually confirmed them.
public final class UploadQueue {

    private let spool: PointSpool
    private var apiBase = "http://127.0.0.1:8787"
    // `var`, not `let`: a 401 clears the session so later flushes stop retrying.
    private var sessionId: String?

    private var timer: Timer?
    private var isFlushing = false
    private var backoff: TimeInterval = 5
    private let maxBatch = 100
    private var running = false

    public var onAuthFailure: (() -> Void)?

    public init(spool: PointSpool) {
        self.spool = spool
    }

    public func configure(apiBase: String, sessionId: String?) {
        self.apiBase = apiBase
        self.sessionId = sessionId
    }

    public func start() {
        guard !running else { return }
        running = true
        scheduleNext(after: 5)
    }

    public func stop() {
        running = false
        timer?.invalidate()
        timer = nil
    }

    /// Called from the location callback; coalesces bursts into one upload.
    public func flushSoon() {
        scheduleNext(after: 0.5)
    }

    private func scheduleNext(after delay: TimeInterval) {
        guard running else { return }
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
            self?.flush()
        }
    }

    /// One batch. Exposed (not private) so it can be driven from tests.
    @discardableResult
    public func flush() -> Bool {
        guard !isFlushing, let token = sessionId, !token.isEmpty else { return false }
        let batch = spool.peek(limit: maxBatch)
        guard !batch.isEmpty else {
            scheduleNext(after: 20)
            return true
        }

        isFlushing = true
        defer { isFlushing = false }

        guard let url = URL(string: apiBase + "/api/locations") else { return false }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 15
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["points": batch.map(\.jsonObject)])

        let semaphore = DispatchSemaphore(value: 0)
        var succeeded = false
        var authFailed = false

        URLSession.shared.dataTask(with: request) { [weak self] _, response, _ in
            defer { semaphore.signal() }
            guard let self, let http = response as? HTTPURLResponse else { return }
            switch http.statusCode {
            case 200..<300:
                self.spool.discard(first: batch.count)
                succeeded = true
            case 401:
                authFailed = true
            default:
                break
            }
        }.resume()

        // The URLSession callback is on another queue; waiting here keeps the
        // spool bookkeeping strictly ordered, which matters when several
        // flushes are scheduled.
        _ = semaphore.wait(timeout: .now() + 20)

        if authFailed {
            sessionId = nil
            onAuthFailure?()
            stop()
            return false
        }

        if succeeded {
            backoff = 5
            scheduleNext(after: spool.count() > 0 ? 0.5 : 20)
        } else {
            backoff = min(backoff * 2, 300)
            scheduleNext(after: backoff)
        }
        return succeeded
    }
}
