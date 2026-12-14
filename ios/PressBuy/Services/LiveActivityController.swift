import ActivityKit
import Foundation

/// Owns the locally started Live Activities for purchase runs: start on
/// capture, `sync(detail:)` on every fresh server detail (update, or end when
/// the run reaches a terminal phase), and explicit end. Push tokens from
/// locally started activities are registered with the orchestrator as they
/// arrive.
final class LiveActivityController {
    static let shared = LiveActivityController()

    init() {}

    /// Starts an activity for a run, or updates the existing one if present.
    func start(attributes: PurchaseActivityAttributes, state: PurchaseContentState) async {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        let clamped = state.clampedToAPNsByteBudget()
        if let existing = activity(forRunID: attributes.runID) {
            await existing.update(ActivityContent(state: clamped, staleDate: staleDate(for: clamped)))
            return
        }
        do {
            let activity = try Activity.request(
                attributes: attributes,
                content: ActivityContent(state: clamped, staleDate: staleDate(for: clamped)),
                pushType: .token
            )
            observePushToken(activity)
        } catch {
            // ActivityKit refuses (budget, disabled, already started): the
            // server-side push flow can still start the activity later, and
            // `LiveActivityTokenSync` keeps the push-to-start token current.
        }
    }

    /// Applies fresh server state: updates the local activity, starts one if
    /// the run is live but has no local activity, or ends it when terminal.
    func sync(detail: OrderDetailResponse) async {
        let state = detail.contentState.clampedToAPNsByteBudget()
        let isTerminal = detail.phase.isTerminal || state.phase.isTerminal

        guard let existing = activity(forRunID: detail.runID) else {
            guard !isTerminal else { return }
            await start(
                attributes: PurchaseActivityAttributes(
                    runID: detail.runID,
                    chainGeneration: detail.loopholeWindow.currentGeneration,
                    thumbnailFilename: detail.thumbnailFilename
                ),
                state: state
            )
            return
        }

        if isTerminal {
            await existing.end(
                ActivityContent(state: state, staleDate: nil),
                dismissalPolicy: .immediate
            )
            return
        }
        await existing.update(ActivityContent(state: state, staleDate: staleDate(for: state)))
    }

    /// Ends the local activity for a run, if any.
    func end(runID: String) async {
        guard let existing = activity(forRunID: runID) else { return }
        await existing.end(existing.content, dismissalPolicy: .immediate)
    }

    /// Ends every local purchase activity (used on sign-out).
    func endAll() async {
        for activity in Activity<PurchaseActivityAttributes>.activities {
            await activity.end(activity.content, dismissalPolicy: .immediate)
        }
    }

    // MARK: - Helpers

    private func activity(forRunID runID: String) -> Activity<PurchaseActivityAttributes>? {
        Activity<PurchaseActivityAttributes>.activities.first { $0.attributes.runID == runID }
    }

    private func staleDate(for state: PurchaseContentState) -> Date? {
        if let chainEnd = state.chainWindowEndsAt { return chainEnd }
        return nil
    }

    private func observePushToken(_ activity: Activity<PurchaseActivityAttributes>) {
        let runID = activity.attributes.runID
        Task {
            for await tokenData in activity.pushTokenUpdates {
                let hex = tokenData.map { String(format: "%02x", $0) }.joined()
                try? await OrchestratorClient.shared.registerLiveActivityTokens(
                    pushToStartToken: nil,
                    runID: runID,
                    activityPushToken: hex
                )
            }
        }
    }
}
