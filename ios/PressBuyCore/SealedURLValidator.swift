import Foundation

/// Validates https URLs that will be opened in a browser session or handed to a
/// sealed checkout session.
///
/// Two doors:
/// - `validate(_:)` is the strict allowlist: Crossmint hosts and subdomains, the
///   two orchestrator hosts and the two pay-site hosts.
/// - `validateApprovalURL(_:)` is for bank / 3DS approval URLs that arrive in the
///   orchestrator's `sealedSessionURL` field: their hosts are card-network hosts
///   that cannot be enumerated in advance, so any https host is accepted provided
///   it carries no credentials, is not an IP literal and uses the default port.
public nonisolated enum SealedURLValidator {
    private static let exactAllowlist: Set<String> = [
        "crossmint.com",
        "1wt54nvmaw3yekepo2753-backend.rork.live",
        "pressbuy-clone.rork.app",
        "api.pressbuy.app",
        "1wt54nvmaw3yekepo2753-web.rork.live",
        "pressbuy-clone-8c74f5.rork.app",
        "pay.pressbuy.app",
    ]

    /// Strict allowlist validation. Returns nil for anything that is not an
    /// allowlisted https URL without credentials.
    public static func validate(_ string: String) -> URL? {
        guard let url = sanitizedHTTPSURL(string) else { return nil }
        guard let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        if exactAllowlist.contains(host) { return url }
        if host == "crossmint.com" || host.hasSuffix(".crossmint.com") { return url }
        return nil
    }

    /// https-only validation for orchestrator-supplied approval URLs
    /// (`sealedSessionURL`): any host, but no credentials, no IP-literal host and
    /// no non-default port.
    public static func validateApprovalURL(_ string: String) -> URL? {
        sanitizedHTTPSURL(string)
    }

    private static func sanitizedHTTPSURL(_ string: String) -> URL? {
        guard let url = URL(string: string),
              url.scheme?.lowercased() == "https",
              let host = url.host?.lowercased(),
              !host.isEmpty,
              url.user == nil,
              url.password == nil,
              !isIPLiteralHost(host),
              url.port == nil || url.port == 443
        else { return nil }
        return url
    }

    private static func isIPLiteralHost(_ host: String) -> Bool {
        if host.contains(":") { return true }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count == 4 else { return false }
        return labels.allSatisfy { label in
            guard label.count >= 1, label.count <= 3,
                  label.allSatisfy({ $0.isNumber }),
                  let value = Int(label), value <= 255
            else { return false }
            return true
        }
    }
}
