import Foundation

/// Paths inside the shared App Group container, with a temporary-directory fallback
/// when the container is unavailable (for example in a unit-test host without the
/// App Group entitlement). Extension-safe: no `UIApplication` references.
public nonisolated enum AppGroupPaths {
    public static var containerURL: URL {
        if let url = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: PressBuyConstants.appGroupID
        ) {
            return url
        }
        return FileManager.default.temporaryDirectory
            .appendingPathComponent("PressBuyAppGroupFallback", isDirectory: true)
    }

    public static func directory(named name: String) -> URL {
        let sanitized = name.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        let safeName = sanitized.isEmpty ? "PressBuyData" : sanitized
        let url = containerURL.appendingPathComponent(safeName, isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    public static var thumbnailDirectory: URL { directory(named: "Thumbnails") }
    public static var spoolDirectory: URL { directory(named: "CaptureSpool") }
    public static var lockDirectory: URL { directory(named: "Locks") }

    public static var captureDebounceLockURL: URL {
        lockDirectory.appendingPathComponent("capture-debounce.lock")
    }

    /// Writes data with `.completeUntilFirstUserAuthentication` protection after
    /// first trying an atomic write. Returns the destination URL.
    @discardableResult
    public static func writeProtected(_ data: Data, to destination: URL) throws -> URL {
        try FileManager.default.createDirectory(
            at: destination.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try data.write(
            to: destination,
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        )
        return destination
    }
}
