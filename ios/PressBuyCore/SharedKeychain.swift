import Foundation
import Security

/// Keychain access through the shared keychain access group
/// (`com.pressbuy.app.shared`), so the app, the Live Activity extension (its
/// order intents) and the Share extension all read/write the same items.
/// Extension-safe Security-framework API only. Every entry point is
/// `nonisolated`: this file is compiled into three targets under
/// `SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor`.
public nonisolated enum SharedKeychain {
    /// Account names used by the session store.
    public nonisolated enum Account {
        public static let session = "com.pressbuy.session"
    }

    /// The access-group spellings tried in order. The entitlement is
    /// `$(AppIdentifierPrefix)com.pressbuy.app.shared`; some provisioning
    /// profiles accept the bare suffix, others need the team prefix, and a
    /// query with no group falls back to the process default group (the first
    /// keychain-access-groups entry, which is the shared group in every
    /// PressBuy target). Trying each spelling and keeping the first that the
    /// keychain accepts keeps reads and writes pointed at one item.
    private static var accessGroupCandidates: [String?] {
        [PressBuyConstants.keychainGroupSuffix, nil]
    }

    /// Replaces the value stored under `account`, or adds it. Items are
    /// readable `AfterFirstUnlock` so background intents and extensions can
    /// use them after the first device unlock.
    @discardableResult
    public static func set(_ account: String, value: String) -> Bool {
        guard let data = value.data(using: .utf8) else { return false }
        for group in accessGroupCandidates {
            var query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrAccount as String: account,
            ]
            if let group { query[kSecAttrAccessGroup as String] = group }
            let attributes: [String: Any] = [kSecValueData as String: data]
            let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
            if status == errSecSuccess { return true }
            if status == errSecItemNotFound {
                var item = query
                item[kSecValueData as String] = data
                item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
                if SecItemAdd(item as CFDictionary, nil) == errSecSuccess { return true }
            }
            if status != errSecMissingEntitlement && status != errSecItemNotFound {
                // Genuine failure (for example a locked keychain): do not try
                // other spellings against a possibly half-written item set.
                return false
            }
        }
        return false
    }

    public static func get(_ account: String) -> String? {
        for group in accessGroupCandidates {
            var query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrAccount as String: account,
                kSecReturnData as String: true,
            ]
            if let group { query[kSecAttrAccessGroup as String] = group }
            var result: AnyObject?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            if status == errSecSuccess, let data = result as? Data,
               let value = String(data: data, encoding: .utf8) {
                return value
            }
            if status != errSecItemNotFound && status != errSecMissingEntitlement {
                return nil
            }
        }
        return nil
    }

    public static func delete(_ account: String) {
        for group in accessGroupCandidates {
            var query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrAccount as String: account,
            ]
            if let group { query[kSecAttrAccessGroup as String] = group }
            SecItemDelete(query as CFDictionary)
        }
    }
}
