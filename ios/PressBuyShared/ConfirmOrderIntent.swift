import AppIntents
import Foundation

/// Confirm Buy button on the Live Activity (awaiting-confirm island).
/// Requires device authentication; never allowed without unlock.
/// No foreground navigation is performed from this intent.
public struct ConfirmOrderIntent: LiveActivityIntent {
    public static let title: LocalizedStringResource = "Confirm Buy"
    public static let description = IntentDescription("Confirm this PressBuy order at the locked landed total.")
    public static var authenticationPolicy: IntentAuthenticationPolicy? { .requiresAuthentication }

    @Parameter(title: "Run ID")
    public var runID: String

    public init() {}
    public init(runID: String) { self.runID = runID }

    public func perform() async throws -> some IntentResult & ProvidesDialog {
        _ = try await OrchestratorClient.shared.confirmOrder(runID: runID)
        return .result(dialog: IntentDialog("Order confirmed."))
    }
}
