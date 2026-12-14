import Foundation

/// Hands a deep link produced inside an extension or a Live Activity intent to the
/// app root router. The app reads it with `take()` when the scene becomes active.
/// Stored as the link's URL string in App Group defaults; only links that
/// `PressBuyDeepLink` accepts are ever stored or returned.
public nonisolated enum PendingDeepLinkStore {
    private static let linkKey = "pressbuy.pendingDeepLink"

    private static var defaults: UserDefaults {
        UserDefaults(suiteName: PressBuyConstants.appGroupID) ?? .standard
    }

    public static func set(_ link: PressBuyDeepLink) {
        defaults.set(link.url.absoluteString, forKey: linkKey)
    }

    public static func take() -> PressBuyDeepLink? {
        guard let raw = defaults.string(forKey: linkKey) else { return nil }
        defaults.removeObject(forKey: linkKey)
        guard let url = URL(string: raw) else { return nil }
        return PressBuyDeepLink(url: url)
    }
}
