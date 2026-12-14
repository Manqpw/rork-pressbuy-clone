import ActivityKit
import Foundation

/// Registers Live Activity APNs tokens with the orchestrator:
/// - the push-to-start token stream (used for 7h 50m chain renewal starts),
/// - each active activity's per-activity push token stream.
///
/// Started once from `PressBuyApp.init()`. Registration failures are ignored:
/// the next token delivery (or the next activity start) retries, and the
/// server treats re-registration as idempotent.
enum LiveActivityTokenSync {
    static func start() {
        Task {
            await syncPushToStartToken()
        }
        Task {
            await syncActivityTokens()
        }
    }

    /// Long-lived stream: every new push-to-start token is registered.
    private static func syncPushToStartToken() async {
        for await tokenData in Activity<PurchaseActivityAttributes>.pushToStartTokenUpdates {
            let hex = tokenData.map { String(format: "%02x", $0) }.joined()
            guard SessionTokenStore.isSignedIn else { continue }
            try? await OrchestratorClient.shared.registerLiveActivityTokens(
                pushToStartToken: hex,
                runID: nil,
                activityPushToken: nil
            )
        }
    }

    /// Observes the push token of every currently active activity, and picks
    /// up activities started later by polling the activity list (ActivityKit
    /// offers no new-activity stream). Activities started locally are also
    /// observed by `LiveActivityController`; registration is idempotent.
    private static func syncActivityTokens() async {
        var observedIDs: Set<String> = []
        while !Task.isCancelled {
            for activity in Activity<PurchaseActivityAttributes>.activities {
                guard observedIDs.insert(activity.id).inserted else { continue }
                let runID = activity.attributes.runID
                Task {
                    for await tokenData in activity.pushTokenUpdates {
                        let hex = tokenData.map { String(format: "%02x", $0) }.joined()
                        guard SessionTokenStore.isSignedIn else { continue }
                        try? await OrchestratorClient.shared.registerLiveActivityTokens(
                            pushToStartToken: nil,
                            runID: runID,
                            activityPushToken: hex
                        )
                    }
                }
            }
            try? await Task.sleep(for: .seconds(5))
        }
    }
}
