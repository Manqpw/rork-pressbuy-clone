import AppIntents
import Foundation

/// Cancel button on the Live Activity (undo window and awaiting-confirm).
/// Always allowed so a user can stop a purchase without unlocking.
/// No foreground navigation is performed from this intent.
public struct CancelOrderIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "Cancel Order"
    public static let description = IntentDescription("Cancel this PressBuy order with no charge.")
    public static var authenticationPolicy: IntentAuthenticationPolicy? { .alwaysAllowed }

    @Parameter(title: "Run ID")
    public var runID: String

    public init() {}
    public init(runID: String) { self.runID = runID }

    public func perform() async throws -> some IntentResult & ProvidesDialog {
        _ = try await OrchestratorClient.shared.cancelOrder(runID: runID)
        return .result(dialog: IntentDialog("Order cancelled."))
    }
}
