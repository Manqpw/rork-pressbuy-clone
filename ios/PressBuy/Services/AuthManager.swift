import AuthenticationServices
import CryptoKit
import Foundation
import SwiftUI
import UIKit

/// Errors raised by the sign-in flow itself (network answers are surfaced
/// through `showError`/`errorMessage` on `AuthManager`).
enum PressBuyAuthError: Error, LocalizedError, Sendable {
    case noCode
    case invalidURL
    case popupTimeout
    case cancelledByUser

    var errorDescription: String? {
        switch self {
        case .noCode: return "No authorization code was returned by sign-in."
        case .invalidURL: return "The sign-in URL was invalid."
        case .popupTimeout: return "Sign-in timed out. Please try again."
        case .cancelledByUser: return "Sign-in was cancelled in the browser."
        }
    }
}

/// Rork Auth sign-in state holder (Apple / Google via
/// `ASWebAuthenticationSession`, PKCE). Tokens are persisted through
/// `SessionTokenStore`'s shared keychain so the Live Activity intents and the
/// Share extension share the same session; token refresh is delegated to
/// `SessionTokenStore` (one shared refresh, 30 s back-off after a failure,
/// session cleared only on an explicit 401 / invalid-grant).
@Observable
final class AuthManager {
    struct User: Codable, Sendable {
        let id: String
        let email: String
        let name: String?
        let picture: String?
    }

    var user: User?
    var isLoading = true
    var isSigningIn = false
    var showError = false
    var errorMessage = ""

    private let authURL = Config.EXPO_PUBLIC_RORK_AUTH_URL
    private let appKey = Config.EXPO_PUBLIC_RORK_APP_KEY
    private let projectID = Config.EXPO_PUBLIC_PROJECT_ID
    // Rork keeps a sign-in start for 5 minutes; an older verifier is never reused.
    private let pendingSignInLifetime: TimeInterval = 5 * 60
    private var pendingSignIn: (verifier: String, startedAt: Date)?
    private var exchangedCodes = Set<String>()
    private var webAuthSession: ASWebAuthenticationSession?
    // Goes up on every sign-in and sign-out, so a late refresh answer can tell
    // that the session it asked for is gone.
    private var sessionGeneration = 0

    /// Injected by Rork into UserDefaults at install time on the iOS Simulator
    /// only. Read on every access (never cached) so a hint written after
    /// launch still picks up on the next tap.
    private var developerHint: String? {
        UserDefaults.standard.string(forKey: "RORK_DEVELOPER_HINT")
    }

    private var authEnv: String {
        #if targetEnvironment(simulator)
        return "simulator"
        #else
        return "native"
        #endif
    }

    init() {
        SessionTokenStore.configure(authURL: authURL, appKey: appKey)
        Task { await checkAuth() }
    }

    // MARK: - Session state

    /// Restores the stored session on launch. A network failure during refresh
    /// keeps the user signed in with the stored identity; only a session the
    /// store has cleared (explicit 401) signs the user out.
    func checkAuth() async {
        defer { isLoading = false }

        if SessionTokenStore.isSignedIn {
            if let token = await SessionTokenStore.validAccessToken(),
               let restored = userFromToken(token) {
                user = restored
                await syncConsentMirror()
                return
            }
            if let stored = SessionTokenStore.storedAccessToken,
               let restored = userFromToken(stored, allowExpired: true) {
                user = restored
                return
            }
        }
        user = nil
    }

    /// A valid access token for a backend request, refreshed first when it has
    /// expired (or is about to). Pass `rejected`, the token the backend just
    /// answered 401 to, to force one refresh; the result is only ever returned
    /// for the same user the rejected token belonged to.
    func accessToken(rejected: String? = nil) async -> String? {
        let token = await SessionTokenStore.validAccessToken(rejecting: rejected)
        if let token, let restored = userFromToken(token) {
            user = restored
        }
        if let token, let rejected,
           userFromToken(token, allowExpired: true)?.id != userFromToken(rejected, allowExpired: true)?.id {
            return nil
        }
        return token
    }

    func signOut() async {
        sessionGeneration += 1
        await SessionTokenStore.refreshCoordinator.reset()
        let storedRefreshToken = SessionTokenStore.storedRefreshToken
        #if targetEnvironment(simulator)
        if let injected = UserDefaults.standard.string(forKey: "RORK_AUTH_REFRESH_TOKEN") {
            // The same fingerprint key `SessionTokenStore` uses, so the
            // injected simulator token is never re-adopted after sign-out.
            UserDefaults.standard.set(
                injectedTokenFingerprint(injected),
                forKey: "com.pressbuy.usedInjectedRefreshToken"
            )
        }
        #endif
        SessionTokenStore.clear()
        ConsentStore.setAIConsent(false)
        user = nil
        await LiveActivityController.shared.endAll()

        // End the session on Rork too. Sign-out never waits for it.
        guard let storedRefreshToken, let url = URL(string: "\(authURL)/oauth/revoke") else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(PressBuyAuthPayloads.RevokeBody(app_key: appKey, refresh_token: storedRefreshToken))
        Task { _ = try? await URLSession.shared.data(for: request) }
    }

    // MARK: - Sign-in

    func signIn(provider: String) async {
        isSigningIn = true
        defer { isSigningIn = false }
        do {
            // Reuse a sign-in that is still pending: a second tap would
            // otherwise replace its verifier and the first code is refused.
            let now = Date()
            if let pending = pendingSignIn,
               !(0..<pendingSignInLifetime).contains(now.timeIntervalSince(pending.startedAt)) {
                pendingSignIn = nil
            }
            let started = pendingSignIn ?? (verifier: generateCodeVerifier(), startedAt: now)
            pendingSignIn = started
            let challenge = generateCodeChallenge(from: started.verifier)

            guard let url = URL(string: "\(authURL)/oauth/initiate") else {
                setError("Invalid sign-in URL.")
                return
            }
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            var body: [String: String] = [
                "app_key": appKey,
                "provider": provider,
                "code_challenge": challenge,
                "target": "swift",
                "env": authEnv,
            ]
            if authEnv == "simulator", let hint = developerHint {
                body["developer_hint"] = hint
            }
            request.httpBody = try JSONEncoder().encode(body)

            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                presentServerError(data: data, response: response)
                return
            }
            let initiate = try JSONDecoder().decode(PressBuyAuthPayloads.InitiateResponse.self, from: data)

            let code: String
            if initiate.flow == "popup" {
                do {
                    code = try await pollForCode(state: initiate.state)
                } catch PressBuyAuthError.cancelledByUser {
                    // The backend has flipped to in-app mode; reuse the same URL.
                    code = try await runWebAuthSession(authURL: initiate.auth_url)
                }
            } else {
                code = try await runWebAuthSession(authURL: initiate.auth_url)
            }

            await exchangeCode(code)
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            return
        } catch {
            setError(error.localizedDescription)
        }
    }

    /// Polls `/oauth/poll-code` while the browser popup flow runs in the
    /// developer's host browser (Rork-managed simulator only).
    private func pollForCode(state: String) async throws -> String {
        guard let url = URL(string: "\(authURL)/oauth/poll-code") else {
            throw PressBuyAuthError.invalidURL
        }
        let deadline = Date().addingTimeInterval(5 * 60)
        while Date() < deadline {
            try await Task.sleep(for: .milliseconds(1_500))
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(PressBuyAuthPayloads.PollBody(app_key: appKey, state: state))

            let (data, response) = try await URLSession.shared.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { continue }
            guard let poll = try? JSONDecoder().decode(PressBuyAuthPayloads.PollResponse.self, from: data) else { continue }
            if poll.status == "cancelled" { throw PressBuyAuthError.cancelledByUser }
            if poll.status == "ready", let code = poll.code { return code }
        }
        throw PressBuyAuthError.popupTimeout
    }

    /// Opens the OAuth URL in `ASWebAuthenticationSession` and resolves with
    /// the authorization code from the `rork-<projectID>://auth/callback`
    /// redirect.
    private func runWebAuthSession(authURL authURLString: String) async throws -> String {
        let callbackScheme = "rork-\(projectID)"
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<String, Error>) in
            guard let url = URL(string: authURLString) else {
                continuation.resume(throwing: PressBuyAuthError.invalidURL)
                return
            }
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) { [weak self] callbackURL, error in
                self?.webAuthSession = nil
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                guard let callbackURL,
                      let components = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false),
                      let code = components.queryItems?.first(where: { $0.name == "code" })?.value
                else {
                    continuation.resume(throwing: PressBuyAuthError.noCode)
                    return
                }
                continuation.resume(returning: code)
            }
            self.webAuthSession = session
            session.presentationContextProvider = PressBuyWebAuthPresentationContext.shared
            session.prefersEphemeralWebBrowserSession = false
            _ = session.start()
        }
    }

    /// Exchanges the authorization code for tokens and stores the session in
    /// the shared keychain through `SessionTokenStore`.
    private func exchangeCode(_ code: String) async {
        guard !exchangedCodes.contains(code), let started = pendingSignIn else { return }
        exchangedCodes.insert(code)

        guard let url = URL(string: "\(authURL)/oauth/token") else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(PressBuyAuthPayloads.TokenBody(app_key: appKey, code: code, code_verifier: started.verifier))

        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                presentServerError(data: data, response: response)
                return
            }
            let tokens = try JSONDecoder().decode(PressBuyAuthPayloads.TokenResponse.self, from: data)
            if pendingSignIn?.verifier == started.verifier {
                pendingSignIn = nil
            }
            showError = false
            errorMessage = ""

            let expiresAt = jwtExpiryEpochSec(tokens.access_token)
                ?? Date().timeIntervalSince1970 + 3_600
            SessionTokenStore.save(SessionTokenStore.Session(
                accessToken: tokens.access_token,
                refreshToken: tokens.refresh_token,
                expiresAtEpochSec: expiresAt
            ))
            await SessionTokenStore.refreshCoordinator.reset()
            sessionGeneration += 1

            user = tokens.user ?? userFromToken(tokens.access_token)
            await syncConsentMirror()
        } catch {
            setError("Sign-in failed: \(error.localizedDescription)")
        }
    }

    // MARK: - Helpers

    private func syncConsentMirror() async {
        if let profile = try? await OrchestratorClient.shared.fetchProfile() {
            ConsentStore.setAIConsent(profile.aiConsentAtEpochSec != nil)
        }
    }

    private func userFromToken(_ token: String, allowExpired: Bool = false) -> User? {
        let parts = token.split(separator: ".")
        guard parts.count == 3 else { return nil }
        var base64 = String(parts[1])
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        while base64.count % 4 != 0 { base64.append("=") }
        guard let data = Data(base64Encoded: base64),
              let payload = try? JSONDecoder().decode(PressBuyAuthPayloads.JWTPayload.self, from: data)
        else { return nil }
        if !allowExpired, let exp = payload.exp, Date(timeIntervalSince1970: exp) < Date().addingTimeInterval(60) {
            return nil
        }
        return User(id: payload.sub, email: payload.email ?? "", name: payload.name, picture: payload.picture)
    }

    private func jwtExpiryEpochSec(_ token: String) -> TimeInterval? {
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

    private func generateCodeVerifier() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return base64URLEncoded(Data(bytes))
    }

    private func generateCodeChallenge(from verifier: String) -> String {
        base64URLEncoded(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    private func base64URLEncoded(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private func injectedTokenFingerprint(_ token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func presentServerError(data: Data, response: URLResponse) {
        let statusCode = (response as? HTTPURLResponse)?.statusCode ?? -1
        if let body = try? JSONDecoder().decode(PressBuyAuthPayloads.ErrorResponse.self, from: data) {
            setError(body.error)
        } else {
            setError("Sign-in failed (\(statusCode)).")
        }
    }

    private func setError(_ message: String) {
        errorMessage = message
        showError = true
    }
}

/// Wire payloads for the Rork Auth endpoints, kept in one place.
private enum PressBuyAuthPayloads {
    struct InitiateResponse: Codable, Sendable {
        let auth_url: String
        let state: String
        let flow: String?
    }

    struct PollBody: Encodable, Sendable {
        let app_key: String
        let state: String
    }

    struct PollResponse: Codable, Sendable {
        let status: String
        let code: String?
    }

    struct TokenBody: Encodable, Sendable {
        let app_key: String
        let code: String
        let code_verifier: String
    }

    struct TokenResponse: Codable, Sendable {
        let access_token: String
        let refresh_token: String
        let user: AuthManager.User?
    }

    struct RevokeBody: Encodable, Sendable {
        let app_key: String
        let refresh_token: String
    }

    struct ErrorResponse: Codable, Sendable {
        let error: String
    }

    struct JWTPayload: Codable, Sendable {
        let sub: String
        let email: String?
        let name: String?
        let picture: String?
        let exp: TimeInterval?
    }
}

/// Presentation anchor for `ASWebAuthenticationSession`: the app's key window.
final class PressBuyWebAuthPresentationContext: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = PressBuyWebAuthPresentationContext()

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first { $0.isKeyWindow } ?? ASPresentationAnchor(frame: .zero)
    }
}
