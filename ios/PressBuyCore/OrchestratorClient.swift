import Foundation

public nonisolated enum OrchestratorError: Error, Sendable, LocalizedError {
    case notSignedIn
    case consentRequired
    case digitalGoodsNotSupported
    case server(status: Int, code: String, message: String)
    case transport(String)
    case decoding(String)

    public var errorDescription: String? {
        switch self {
        case .notSignedIn: return "You are not signed in."
        case .consentRequired: return "AI consent is required before sending a capture."
        case .digitalGoodsNotSupported: return "Digital goods cannot be bought through PressBuy."
        case let .server(_, _, message): return message
        case let .transport(message), let .decoding(message): return message
        }
    }
}

/// HTTP client for the PressBuy orchestrator (`/v1/*`).
/// `Sendable` with only `let` stored properties; the background `URLSession` is
/// eagerly created in `init()` (never a `lazy var`). Request bodies are never logged.
public nonisolated final class OrchestratorClient: Sendable {
    public static let shared = OrchestratorClient()

    public let baseURL: URL
    private let session: URLSession
    private let backgroundSession: URLSession

    public init(baseURL: URL = PressBuyBackend.baseURL) {
        self.baseURL = baseURL
        self.session = URLSession(configuration: .default)
        let config = URLSessionConfiguration.background(withIdentifier: PressBuyConstants.backgroundUploadSessionID)
        config.sharedContainerIdentifier = PressBuyConstants.appGroupID
        config.sessionSendsLaunchEvents = true
        self.backgroundSession = URLSession(configuration: config)
    }

    // MARK: - Internal request plumbing (used by OrchestratorClient+Orders)

    func url(forPath path: String, queryItems: [URLQueryItem] = []) -> URL {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        components?.path = path
        components?.queryItems = queryItems.isEmpty ? nil : queryItems
        return components?.url ?? baseURL.appendingPathComponent(path)
    }

    func authorizedData(path: String, method: String, bodyData: Data?, queryItems: [URLQueryItem] = []) async throws -> Data {
        guard var token = await SessionTokenStore.validAccessToken() else { throw OrchestratorError.notSignedIn }
        var didRetryAfter401 = false
        while true {
            var request = URLRequest(url: url(forPath: path, queryItems: queryItems))
            request.httpMethod = method
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            if let bodyData {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = bodyData
            }
            let data: Data
            let status: Int
            do {
                let (responseData, response) = try await session.data(for: request)
                data = responseData
                status = (response as? HTTPURLResponse)?.statusCode ?? 0
            } catch let error as OrchestratorError {
                throw error
            } catch {
                throw OrchestratorError.transport(error.localizedDescription)
            }
            if status == 401, !didRetryAfter401 {
                didRetryAfter401 = true
                guard let refreshed = await SessionTokenStore.validAccessToken(rejecting: token), refreshed != token else {
                    throw mappedError(status: status, data: data)
                }
                token = refreshed
                continue
            }
            if (200..<300).contains(status) { return data }
            throw mappedError(status: status, data: data)
        }
    }

    func mappedError(status: Int, data: Data) -> OrchestratorError {
        let body = try? JSONDecoder().decode(APIErrorBody.self, from: data)
        let code = body?.code ?? "http_\(status)"
        let message = body?.error ?? "Request failed with status \(status)."
        if status == 412, code == "consent_required" { return .consentRequired }
        if status == 422, code == "digital_goods_not_supported" { return .digitalGoodsNotSupported }
        if status == 401 { return .server(status: status, code: code.isEmpty ? "unauthorized" : code, message: message) }
        return .server(status: status, code: code, message: message)
    }

    func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do { return try JSONDecoder().decode(type, from: data) }
        catch { throw OrchestratorError.decoding(error.localizedDescription) }
    }

    func object<T: Decodable, B: Encodable>(_ type: T.Type, path: String, method: String, body: B, queryItems: [URLQueryItem] = []) async throws -> T {
        let data = try await authorizedData(path: path, method: method, bodyData: try encodedBody(body), queryItems: queryItems)
        return try decode(type, from: data)
    }

    func object<T: Decodable>(_ type: T.Type, path: String, method: String, queryItems: [URLQueryItem] = []) async throws -> T {
        let data = try await authorizedData(path: path, method: method, bodyData: nil, queryItems: queryItems)
        return try decode(type, from: data)
    }

    func encodedBody<B: Encodable>(_ body: B) throws -> Data {
        do { return try JSONEncoder().encode(body) }
        catch { throw OrchestratorError.transport(error.localizedDescription) }
    }

    // MARK: - Profile / account / devices

    public func fetchProfile() async throws -> ShoppingProfile {
        try await object(ShoppingProfile.self, path: "/v1/profile", method: "GET")
    }

    public func updateProfile(_ patch: ShoppingProfilePatch) async throws -> ShoppingProfile {
        try await object(ShoppingProfile.self, path: "/v1/profile", method: "PUT", body: patch)
    }

    public func deleteAccount() async throws {
        _ = try await authorizedData(path: "/v1/account", method: "DELETE", bodyData: nil)
    }

    private struct LiveActivityTokenBody: Encodable {
        var pushToStartToken: String?
        var runID: String?
        var activityPushToken: String?
    }

    public func registerLiveActivityTokens(pushToStartToken: String?, runID: String?, activityPushToken: String?) async throws {
        let body = LiveActivityTokenBody(pushToStartToken: pushToStartToken, runID: runID, activityPushToken: activityPushToken)
        _ = try await authorizedData(path: "/v1/devices/live-activity-tokens", method: "POST", bodyData: try encodedBody(body))
    }

    // MARK: - Captures

    public func submitCapture(_ request: CaptureRequest) async throws -> CaptureResponse {
        try await object(CaptureResponse.self, path: "/v1/captures", method: "POST", body: request)
    }

    /// Spools the encoded request into the App Group container (with
    /// `.completeUntilFirstUserAuthentication` protection) and starts a
    /// background `URLSession` upload task for it. The body is never logged.
    public func enqueueBackgroundCapture(_ request: CaptureRequest) throws {
        let bodyData = try encodedBody(request)
        let directory = AppGroupPaths.spoolDirectory
        let spoolURL = directory.appendingPathComponent("\(request.runID)-\(UUID().uuidString).json")
        try AppGroupPaths.writeProtected(bodyData, to: spoolURL)
        let session = backgroundSession
        let url = self.url(forPath: "/v1/captures")
        Task {
            guard let token = await SessionTokenStore.validAccessToken() else { return }
            var httpRequest = URLRequest(url: url)
            httpRequest.httpMethod = "POST"
            httpRequest.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            httpRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let task = session.uploadTask(with: httpRequest, fromFile: spoolURL)
            task.resume()
        }
    }

    // MARK: - SSE order events

    /// Streams `GET /v1/runs/:runID/events`: each `event: detail` frame's JSON
    /// payload decoded as `OrderDetailResponse`. Handles `\r\n`, `:` keep-alive
    /// comments and multi-line `data:` fields; ends cleanly on cancellation.
    public func orderEvents(runID: String) -> AsyncThrowingStream<OrderDetailResponse, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var token = await SessionTokenStore.validAccessToken()
                    var didRetry = false
                    streamLoop: while !Task.isCancelled {
                        guard let currentToken = token else { throw OrchestratorError.notSignedIn }
                        var request = URLRequest(url: url(forPath: "/v1/runs/\(runID)/events"))
                        request.setValue("Bearer \(currentToken)", forHTTPHeaderField: "Authorization")
                        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                        let (bytes, response) = try await session.bytes(for: request)
                        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                        if status == 401, !didRetry {
                            didRetry = true
                            token = await SessionTokenStore.validAccessToken(rejecting: currentToken)
                            continue streamLoop
                        }
                        if !(200..<300).contains(status) {
                            throw OrchestratorError.server(status: status, code: "http_\(status)", message: "Event stream failed with status \(status).")
                        }
                        var eventName: String?
                        var dataBuffer = ""
                        func flush() throws {
                            guard eventName == "detail" || eventName == nil, !dataBuffer.isEmpty,
                                  let data = dataBuffer.data(using: .utf8) else { eventName = nil; dataBuffer = ""; return }
                            let detail = try decode(OrderDetailResponse.self, from: data)
                            continuation.yield(detail)
                            eventName = nil
                            dataBuffer = ""
                        }
                        for try await rawLine in bytes.lines {
                            if Task.isCancelled { break }
                            let line = rawLine.hasSuffix("\r") ? String(rawLine.dropLast()) : rawLine
                            if line.isEmpty { try flush(); continue }
                            if line.hasPrefix(":") { continue }
                            if line.hasPrefix("event:") {
                                eventName = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
                            } else if line.hasPrefix("data:") {
                                let value = String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
                                dataBuffer += dataBuffer.isEmpty ? value : "\n" + value
                            }
                        }
                        try flush()
                        break streamLoop
                    }
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch let error as OrchestratorError {
                    continuation.finish(throwing: error)
                } catch {
                    continuation.finish(throwing: OrchestratorError.transport(error.localizedDescription))
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
