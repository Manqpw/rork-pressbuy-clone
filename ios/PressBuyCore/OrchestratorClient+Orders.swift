import Foundation

/// Order, wallet and bake-off routes on `OrchestratorClient`.
extension OrchestratorClient {
    public func fetchOrders() async throws -> [OrderSummary] {
        let response: OrderListResponse = try await object(OrderListResponse.self, path: "/v1/runs", method: "GET")
        return response.orders
    }

    public func fetchOrderDetail(runID: String) async throws -> OrderDetailResponse {
        try await object(OrderDetailResponse.self, path: "/v1/runs/\(runID)/detail", method: "GET")
    }

    public func updateConfiguration(runID: String, patch: ConfigurationPatch) async throws -> OrderDetailResponse {
        try await object(OrderDetailResponse.self, path: "/v1/runs/\(runID)/configuration", method: "PATCH", body: patch)
    }

    public func selectCandidate(runID: String, candidateID: String?) async throws -> OrderDetailResponse {
        struct Body: Encodable { let candidateId: String? }
        return try await object(OrderDetailResponse.self, path: "/v1/runs/\(runID)/select-candidate", method: "POST", body: Body(candidateId: candidateID))
    }

    public func resumePricing(runID: String) async throws -> OrderDetailResponse {
        try await object(OrderDetailResponse.self, path: "/v1/runs/\(runID)/resume", method: "POST")
    }

    public func confirmOrder(runID: String) async throws -> OrderDetailResponse {
        try await object(OrderDetailResponse.self, path: "/v1/runs/\(runID)/confirm", method: "POST")
    }

    public func cancelOrder(runID: String) async throws -> OrderDetailResponse {
        try await object(OrderDetailResponse.self, path: "/v1/runs/\(runID)/cancel", method: "POST")
    }

    public func approveEscalation(runID: String) async throws -> OrderDetailResponse {
        try await object(OrderDetailResponse.self, path: "/v1/runs/\(runID)/approve", method: "POST")
    }

    public func reconcile(runID: String) async throws -> OrderDetailResponse {
        try await object(OrderDetailResponse.self, path: "/v1/runs/\(runID)/reconcile", method: "POST")
    }

    public func setLiveWindow(runID: String, enabled: Bool) async throws -> OrderDetailResponse {
        struct Body: Encodable { let enabled: Bool }
        return try await object(OrderDetailResponse.self, path: "/v1/runs/\(runID)/live-window", method: "POST", body: Body(enabled: enabled))
    }

    public func simulate(runID: String, event: SimulatedEvent) async throws -> OrderDetailResponse {
        struct Body: Encodable { let event: SimulatedEvent }
        return try await object(OrderDetailResponse.self, path: "/v1/runs/\(runID)/simulate", method: "POST", body: Body(event: event))
    }

    public func downloadWalletArchive(runID: String) async throws -> Data {
        try await authorizedData(path: "/v1/wallet/runs/\(runID)/archive", method: "GET", bodyData: nil)
    }

    public func fetchBakeoffSummary(stage: BakeoffStage) async throws -> BakeoffSummaryResponse {
        try await object(BakeoffSummaryResponse.self, path: "/v1/bakeoff/summary", method: "GET", queryItems: [URLQueryItem(name: "stage", value: stage.rawValue)])
    }

    public func replayBakeoff(limit: Int) async throws -> BakeoffReplayResponse {
        struct Body: Encodable { let limit: Int }
        return try await object(BakeoffReplayResponse.self, path: "/v1/bakeoff/replay", method: "POST", body: Body(limit: limit))
    }
}
