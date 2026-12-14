import Foundation
#if canImport(Darwin)
import Darwin
#endif

/// Cross-process capture debounce: a POSIX `flock(LOCK_EX | LOCK_NB)` on a lock
/// file in the App Group container, with the last-acquire timestamp (epoch
/// seconds) stored inside the file. Deliberately NOT UserDefaults, which cannot
/// serialise the Action Button app process against the Share extension.
public nonisolated final class CaptureDebounceLock: Sendable {
    public let lockFileURL: URL
    private let nowProvider: @Sendable () -> Date

    public init(lockFileURL: URL? = nil, now: @escaping @Sendable () -> Date = { Date() }) {
        self.lockFileURL = lockFileURL ?? AppGroupPaths.captureDebounceLockURL
        self.nowProvider = now
    }

    public static let shared = CaptureDebounceLock()

    /// Convenience matching `tryAcquire(window: 3.0)` on the shared lock.
    public static func tryAcquire(window: TimeInterval = PressBuyConstants.captureDebounceSeconds) -> Bool {
        shared.tryAcquire(window: window)
    }

    /// Returns true and stamps the lock file when the previous successful acquire
    /// is at least `window` seconds old (or never happened). Returns false inside
    /// the window, and false when another process holds the flock.
    public func tryAcquire(window: TimeInterval = PressBuyConstants.captureDebounceSeconds) -> Bool {
        let directory = lockFileURL.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

        let fd = open(lockFileURL.path, O_CREAT | O_RDWR, 0o644)
        guard fd >= 0 else { return false }
        defer { close(fd) }

        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { return false }
        defer { flock(fd, LOCK_UN) }

        let now = nowProvider().timeIntervalSince1970
        var lastAcquired: Double = 0
        var buffer = Data(count: 64)
        let bytesRead = buffer.withUnsafeMutableBytes { rawBuffer -> Int in
            guard let base = rawBuffer.baseAddress else { return 0 }
            return read(fd, base, rawBuffer.count)
        }
        if bytesRead > 0 {
            buffer.count = bytesRead
            if let text = String(data: buffer, encoding: .utf8),
               let value = Double(text.trimmingCharacters(in: .whitespacesAndNewlines)) {
                lastAcquired = value
            }
        }

        guard now - lastAcquired >= window else { return false }

        let stamp = Data(String(now).utf8)
        _ = lseek(fd, 0, SEEK_SET)
        _ = stamp.withUnsafeBytes { rawBuffer in
            guard let base = rawBuffer.baseAddress else { return 0 }
            return write(fd, base, rawBuffer.count)
        }
        _ = ftruncate(fd, off_t(stamp.count))
        return true
    }
}
