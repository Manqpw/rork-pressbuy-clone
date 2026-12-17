import ActivityKit
import AppIntents
import Foundation

/// Action Button / Siri / Shortcuts entry point: "Buy on screen".
/// Requires device authentication (never `.alwaysAllowed`). When the caller
/// supplies a screenshot file it is captured through `CaptureCoordinator`;
/// otherwise the app opens so the user can pick an image or paste a link.
/// Every terminal path cleans up any Live Activity started during the run.
struct BuyOnScreenItemIntent: AppIntent {
    static let title: LocalizedStringResource = "Buy on Screen"
    static let description = IntentDescription("Start a PressBuy purchase from a screenshot of the item on screen.")
    static var authenticationPolicy: IntentAuthenticationPolicy? { .requiresAuthentication }
    static var openAppWhenRun: Bool { true }

    static var parameterSummary: some ParameterSummary {
        Summary("Buy on screen")
    }

    @Parameter(title: "Screenshot", description: "Optional screenshot image file to buy from.")
    var screenshot: IntentFile?

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard SessionTokenStore.isSignedIn else {
            return .result(dialog: IntentDialog("Sign in to PressBuy first, then try again."))
        }
        guard let imageData = screenshot?.data, !imageData.isEmpty else {
            return .result(dialog: IntentDialog("Open PressBuy to pick the screenshot or paste the item link."))
        }

        let activitiesBefore = Set(Activity<PurchaseActivityAttributes>.activities.map(\.id))
        do {
            let response = try await CaptureCoordinator.shared.capture(
                imageData: imageData,
                sourceURL: nil,
                trigger: .actionButton,
                shouldStripSystemChrome: true
            )
            let title = response.contentState.title.isEmpty ? "your item" : response.contentState.title
            return .result(dialog: IntentDialog("PressBuy is checking \(title). Track it on the Dynamic Island."))
        } catch {
            // Terminal cleanup: end any activity started by this run.
            for activity in Activity<PurchaseActivityAttributes>.activities where !activitiesBefore.contains(activity.id) {
                await activity.end(activity.content, dismissalPolicy: .immediate)
            }
            throw error
        }
    }
}
