import Foundation
import Observation

/// Errors raised locally by `CaptureCoordinator` before any network call.
nonisolated enum CaptureCoordinatorError: Error, Sendable, LocalizedError {
    case alreadyCapturing
    case debounced
    case missingContent

    var errorDescription: String? {
        switch self {
        case .alreadyCapturing: return "A capture is already in progress."
        case .debounced: return "That capture was just started. Wait a moment and try again."
        case .missingContent: return "No screenshot, photo or link to capture."
        }
    }
}

/// The app-side capture pipeline: in-process debounce plus the cross-process
/// `CaptureDebounceLock`, thumbnail + OCR + barcode extraction through the
/// core `CaptureRequestBuilder`, the AI-consent guard (image bytes leave the
/// phone only after `ConsentStore.hasAIConsent`), upload through
/// `OrchestratorClient`, and a local Live Activity start for the new run.
@Observable
final class CaptureCoordinator {
    static let shared = CaptureCoordinator()

    var isCapturing = false
    var lastRunID: String?

    init() {}

    /// Captures an image and/or source URL. At least one must be non-nil.
    /// `shouldStripSystemChrome` is true for full device screenshots and
    /// false for gallery photos and share-sheet images.
    func capture(
        imageData: Data?,
        sourceURL: URL?,
        trigger: TriggerSource,
        shouldStripSystemChrome: Bool
    ) async throws -> CaptureResponse {
        guard !isCapturing else { throw CaptureCoordinatorError.alreadyCapturing }
        guard imageData != nil || sourceURL != nil else { throw CaptureCoordinatorError.missingContent }
        guard CaptureDebounceLock.tryAcquire() else { throw CaptureCoordinatorError.debounced }

        isCapturing = true
        defer { isCapturing = false }

        let request = try await CaptureRequestBuilder.build(
            imageData: imageData,
            sourceURL: sourceURL,
            trigger: trigger,
            shouldStripSystemChrome: shouldStripSystemChrome
        )

        let response = try await OrchestratorClient.shared.submitCapture(request)
        lastRunID = response.runID

        // Start the local activity from the server's canonical attributes and
        // content state; the server's push updates take over from here.
        let attributes = PurchaseActivityAttributes(
            runID: response.runID,
            chainGeneration: response.attributes.chainGeneration,
            thumbnailFilename: response.attributes.thumbnailFilename
        )
        await LiveActivityController.shared.start(
            attributes: attributes,
            state: response.contentState.clampedToAPNsByteBudget()
        )
        return response
    }
}
