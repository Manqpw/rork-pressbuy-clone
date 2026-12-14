import Foundation

/// App Group mirror of `ShoppingProfile.aiConsentAtEpochSec`, readable from the
/// app, the Share extension and the Live Activity extension before any network call.
public nonisolated enum ConsentStore {
    private static let consentKey = "pressbuy.aiConsentGranted"

    private static var defaults: UserDefaults {
        UserDefaults(suiteName: PressBuyConstants.appGroupID) ?? .standard
    }

    public static var hasAIConsent: Bool {
        defaults.bool(forKey: consentKey)
    }

    public static func setAIConsent(_ granted: Bool) {
        defaults.set(granted, forKey: consentKey)
    }
}
