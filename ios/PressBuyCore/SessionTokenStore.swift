import CryptoKit
import Foundation

/// The Rork Auth session (access token, refresh token, expiry) shared across
/// the app, the Live Activity intents and the Share extension through the
/// shared keychain access group.
///
/// Refreshing follows the rork-auth Swift guide: `POST {authURL}/oauth/refresh`
/// with `{ app_key, refresh_token }`. A network failure (or 429/5xx) keeps the
/// session untouched; only an explicit 401 / invalid-grant answer clears it.
/// Concurrent callers share a single in-flight refresh via
/// `TokenRefreshCoordinator`. Extension-safe API only.
public nonisolated enum SessionTokenStore {
    /// Decoded persisted session.
    public nonisolated struct Session: Codable, Sendable {
        public var accessToken: String
        public var refreshToken: String
        /// Seconds since 1970 at which the access token expires.
        public var expiresAtEpochSec: TimeInterval

        public init(accessToken: String, refreshToken: String, expiresAtEpochSec: TimeInterval) {
            self.accessToken = accessToken
            self.refreshToken = refreshToken
            self.expiresAtEpochSec = expiresAtEpochSec
        }
    }

    // Public Rork Auth configuration mirrored into the App Group defaults so
    // extensions (which have no access to the app target's Config) can refresh
    // too. The app key is a public client key, not a secret. The app target
    // publishes these from its generated Config at launch (AuthManager.init);
    // they persist across launches.
    private static let configDefaultsKey = "com.pressbuy.rorkAuthConfig"
    private static let injectedTokenUsedKey = "com.pressbuy.usedInjectedRefreshToken"

    static let refreshCoordinator = TokenRefreshCoordinator()

    private struct AuthConfig: Codable, Sendable {
        var authURL: String
        var appKey: String
    }

    /// Publishes the public Rork Auth base URL and app key for every process.
    /// Called by the app target from its generated `Config` values.
    public static func configure(authURL: String, appKey: String) {
        let trimmedURL = authURL.hasSuffix("/") ? String(authURL.dropLast()) : authURL
        let config = AuthConfig(
            authURL: trimmedURL.isEmpty ? "https://api.rork.com" : trimmedURL,
            appKey: appKey
        )
        guard let data = try? JSONEncoder().encode(config),
              let defaults = UserDefaults(suiteName: PressBuyConstants.appGroupID)
        else { return }
        defaults.set(data, forKey: configDefaultsKey)
    }

    private static var authConfig: AuthConfig {
        if let defaults = UserDefaults(suiteName: PressBuyConstants.appGroupID),
           let data = defaults.data(forKey: configDefaultsKey),
           let config = try? JSONDecoder().decode(AuthConfig.self, from: data) {
            return config
        }
        return AuthConfig(authURL: "https://api.rork.com", appKey: "")
    }

    // MARK: - Persistence

    public static func save(accessToken: String, refreshToken: String, expiresIn: TimeInterval) {
        save(Session(
            accessToken: accessToken,
            refreshToken: refreshToken,
            expiresAtEpochSec: Date().timeIntervalSince1970 + max(expiresIn, 0)
        ))
    }

    public static func save(_ session: Session) {
        guard let data = try? JSONEncoder().encode(session),
              let json = String(data: data, encoding: .utf8) else { return }
        SharedKeychain.set(SharedKeychain.Account.session, value: json)
    }

    public static func clear() {
        SharedKeychain.delete(SharedKeychain.Account.session)
    }

    /// The persisted session, if any. On the simulator, adopts the refresh
    /// token Rork injects into UserDefaults once (guide behavior) when the app
    /// has no session of its own.
    public static var storedSession: Session? {
        if let json = SharedKeychain.get(SharedKeychain.Account.session),
           let data = json.data(using: .utf8),
           let session = try? JSONDecoder().decode(Session.self, from: data) {
            return session
        }
        return adoptInjectedSimulatorSession()
    }

    public static var storedAccessToken: String? { storedSession?.accessToken }
    public static var storedRefreshToken: String? { storedSession?.refreshToken }

    /// True while a session (a refresh token) is held, even if the access
    /// token has expired and a refresh is still outstanding.
    public static var isSignedIn: Bool { storedSession?.refreshToken.isEmpty == false }

    private static func adoptInjectedSimulatorSession() -> Session? {
        #if targetEnvironment(simulator)
        guard let injected = UserDefaults.standard.string(forKey: "RORK_AUTH_REFRESH_TOKEN"),
              !injected.isEmpty,
              UserDefaults.standard.string(forKey: injectedTokenUsedKey) != fingerprint(injected),
              let accessToken = UserDefaults.standard.string(forKey: "RORK_AUTH_ACCESS_TOKEN"),
              !accessToken.isEmpty
        else { return nil }
        let session = Session(
            accessToken: accessToken,
            refreshToken: injected,
            expiresAtEpochSec: jwtExpiryEpochSec(accessToken) ?? 0
        )
        save(session)
        UserDefaults.standard.set(fingerprint(injected), forKey: injectedTokenUsedKey)
        return session
        #else
        return nil
        #endif
    }

    private static func fingerprint(_ token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func jwtExpiryEpochSec(_ token: String) -> TimeInterval? {
        let parts = token.split(separator: ".")
        guard parts.count == 3 else { return nil }
        var base64 = String(parts[1])
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        while base64.count % 4 != 0 { base64.append("=") }
        guard let data = Data(base64Encoded: base64),
              let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let exp = payload["exp"] as? NSNumber
        else { return nil }
        return exp.doubleValue
    }

    // MARK: - Access token

    /// Returns a usable access token, refreshing through Rork Auth when the
    /// stored token is expired (or within a minute of expiry) or equals
    /// `rejected` (the token the server just answered 401 to). Concurrent
    /// callers share one refresh. A network failure keeps the session and
    /// returns nil; only an explicit 401 / invalid-grant clears it.
    public static func validAccessToken(rejecting rejected: String? = nil) async -> String? {
        guard let session = storedSession else { return nil }
        let now = Date().timeIntervalSince1970
        if session.accessToken != rejected, session.expiresAtEpochSec > now + 60 {
            return session.accessToken
        }
        return await refreshCoordinator.refresh(forceRejecting: rejected)
    }

    /// Performs the actual refresh request. Called only by
    /// `TokenRefreshCoordinator`, which deduplicates concurrent callers.
    static func performRefresh() async -> String? {
        guard let session = storedSession, !session.refreshToken.isEmpty else { return nil }
        let config = authConfig
        guard !config.appKey.isEmpty, let url = URL(string: "\(config.authURL)/oauth/refresh") else {
            return nil
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        struct Body: Encodable, Sendable { let app_key: String; let refresh_token: String }
        request.httpBody = try? JSONEncoder().encode(Body(app_key: config.appKey, refresh_token: session.refreshToken))

        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = 15
        let refreshSession = URLSession(configuration: configuration)

        struct RefreshResponse: Decodable, Sendable {
            let access_token: String
            let expires_in: TimeInterval?
        }
        struct ErrorBody: Decodable, Sendable { let error: String?; let code: String? }

        let result: (Data, URLResponse)?
        do {
            result = try await refreshSession.data(for: request)
        } catch {
            // Network failure says nothing about the session: keep it.
            return nil
        }
        guard let (data, response) = result, let http = response as? HTTPURLResponse else { return nil }

        if http.statusCode == 401 {
            clear()
            return nil
        }
        guard http.statusCode == 200 else {
            // 429 / 5xx: keep the session, try again on a later call.
            return nil
        }
        guard let decoded = try? JSONDecoder().decode(RefreshResponse.self, from: data) else {
            if let errorBody = try? JSONDecoder().decode(ErrorBody.self, from: data),
               (errorBody.code == "invalid_grant" || errorBody.error == "invalid_grant") {
                clear()
            }
            return nil
        }

        let expiresIn = decoded.expires_in ?? max((jwtExpiryEpochSec(decoded.access_token) ?? (Date().timeIntervalSince1970 + 3600)) - Date().timeIntervalSince1970, 0)
        // A sign-out or account switch during the request wins: only persist
        // when the refresh token we refreshed for is still the stored one.
        guard storedSession?.refreshToken == session.refreshToken else { return nil }
        save(accessToken: decoded.access_token, refreshToken: session.refreshToken, expiresIn: expiresIn)
        return decoded.access_token
    }
}

/// Deduplicates concurrent refreshes: every caller awaits the same in-flight
/// task, and a short cooldown after a failed (network) refresh stops a retry
/// storm while keeping the session alive.
public actor TokenRefreshCoordinator {
    private var inFlight: Task<String?, Never>?
    private var retryAfter: Date = .distantPast

    public init() {}

    public func refresh(forceRejecting rejected: String?) async -> String? {
        // Re-check under the actor: another caller may already have refreshed.
        if let session = SessionTokenStore.storedSession,
           session.accessToken != rejected,
           session.expiresAtEpochSec > Date().timeIntervalSince1970 + 60 {
            return session.accessToken
        }
        if let inFlight { return await inFlight.value }
        if Date() < retryAfter { return nil }

        let task = Task { await SessionTokenStore.performRefresh() }
        inFlight = task
        let token = await task.value
        inFlight = nil
        if token == nil, SessionTokenStore.isSignedIn {
            // The session survived (network failure): back off before retrying.
            retryAfter = Date().addingTimeInterval(30)
        }
        return token
    }

    /// Drops any in-flight/shared refresh (called on sign-out / sign-in).
    public func reset() {
        inFlight = nil
        retryAfter = .distantPast
    }
}
