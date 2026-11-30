import Foundation

/// One breadcrumb waiting to be uploaded.
public struct SpooledPoint: Codable {
    public let latitude: Double
    public let longitude: Double
    public let accuracy: Double
    public let speed: Double?
    public let timestamp: Date

    public init(latitude: Double, longitude: Double, accuracy: Double, speed: Double?, timestamp: Date) {
        self.latitude = latitude
        self.longitude = longitude
        self.accuracy = accuracy
        self.speed = speed
        self.timestamp = timestamp
    }

    /// Matches the server's `/api/locations` point schema.
    public var jsonObject: [String: Any] {
        var dict: [String: Any] = [
            "lat": latitude,
            "lng": longitude,
            "accuracy": accuracy,
            "ts": Int(timestamp.timeIntervalSince1970 * 1000)
        ]
        if let speed { dict["speed"] = speed }
        return dict
    }
}

/// Durable, append-only point storage.
///
/// iOS suspends and can terminate a backgrounded app without warning, so the
/// only safe place for a not-yet-uploaded fix is a file on disk. Newline
/// delimited JSON keeps appends cheap and lets a partial line be discarded
/// rather than corrupting the whole spool.
public final class PointSpool {

    private let fileURL: URL
    private let queue = DispatchQueue(label: "top.pairly.spool")
    /// A dead zone should cost nothing, but it must not fill the disk either.
    private let maxPoints = 5000

    public init(filename: String = "points.ndjson") {
        let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        fileURL = base.appendingPathComponent(filename)
    }

    public func append(_ point: SpooledPoint) {
        queue.async {
            guard let data = try? JSONEncoder().encode(point) else { return }
            var line = data
            line.append(0x0A) // newline
            if let handle = try? FileHandle(forWritingTo: self.fileURL) {
                defer { try? handle.close() }
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: line)
            } else {
                try? line.write(to: self.fileURL, options: .atomic)
            }
            self.trimIfNeeded()
        }
    }

    /// Read up to `limit` points without removing them.
    public func peek(limit: Int) -> [SpooledPoint] {
        queue.sync {
            let all = readAll()
            return Array(all.prefix(limit))
        }
    }

    /// Remove the first `count` points, keeping anything that arrived meanwhile.
    public func discard(first count: Int) {
        queue.async {
            let all = self.readAll()
            guard count > 0 else { return }
            let remaining = Array(all.dropFirst(count))
            self.writeAll(remaining)
        }
    }

    public func count() -> Int {
        queue.sync { readAll().count }
    }

    public func clear() {
        queue.async { try? FileManager.default.removeItem(at: self.fileURL) }
    }

    // MARK: - Private

    private func readAll() -> [SpooledPoint] {
        guard let data = try? Data(contentsOf: fileURL),
              let text = String(data: data, encoding: .utf8)
        else { return [] }

        let decoder = JSONDecoder()
        return text
            .split(separator: "\n")
            .compactMap { line in
                // A crash mid-append can leave a truncated final line. Skip it
                // instead of losing the whole spool.
                guard let lineData = line.data(using: .utf8) else { return nil }
                return try? decoder.decode(SpooledPoint.self, from: lineData)
            }
    }

    private func writeAll(_ points: [SpooledPoint]) {
        guard !points.isEmpty else {
            try? FileManager.default.removeItem(at: fileURL)
            return
        }
        let encoder = JSONEncoder()
        let text = points
            .compactMap { try? encoder.encode($0) }
            .compactMap { String(data: $0, encoding: .utf8) }
            .joined(separator: "\n") + "\n"
        try? text.data(using: .utf8)?.write(to: fileURL, options: .atomic)
    }

    private func trimIfNeeded() {
        let all = readAll()
        guard all.count > maxPoints else { return }
        writeAll(Array(all.suffix(maxPoints)))
    }
}
