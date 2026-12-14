import Foundation

/// Shared capture pipeline used by the app (`CaptureCoordinator`), the share
/// extension and Visual Intelligence: thumbnail processing, on-device OCR /
/// barcode extraction through `ScreenSignalExtractor`, the AI-consent guard,
/// and construction of the wire `CaptureRequest`.
///
/// Consent rule: image bytes (`imageBase64`) are only placed in the request
/// when `ConsentStore.hasAIConsent` is true. Without consent an image-only
/// capture is refused locally with `OrchestratorError.consentRequired`; a
/// capture that also carries a source URL may still be sent as a URL-only
/// request with no image bytes.
public nonisolated enum CaptureRequestBuilder {
    /// Builds a capture request. When `imageData` is present the thumbnail is
    /// written to the App Group container and on-device signals are extracted
    /// from the processed upload JPEG.
    public static func build(
        imageData: Data?,
        sourceURL: URL?,
        trigger: TriggerSource,
        shouldStripSystemChrome: Bool
    ) async throws -> CaptureRequest {
        let runID = UUID().uuidString
        let hasConsent = ConsentStore.hasAIConsent

        var thumbnailFilename = ThumbnailStore.filename(forRunID: runID)
        var uploadJPEG: Data?
        var aspectRatio: Double?
        var ocrBlocks: [OcrBlock]?
        var gtins: [String]?
        var visibleURL: URL?

        if let imageData {
            let processed = try await ThumbnailStore.processScreenshot(
                imageData: imageData,
                runID: runID,
                shouldStripSystemChrome: shouldStripSystemChrome
            )
            thumbnailFilename = processed.thumbnailFilename
            uploadJPEG = processed.uploadJPEG
            aspectRatio = processed.aspectRatio

            // On-device extraction is best-effort: a Vision failure must not
            // lose the capture, the server can still work from the image.
            if let signals = try? await ScreenSignalExtractor.extractSignals(imageData: processed.uploadJPEG) {
                ocrBlocks = signals.ocrBlocks.isEmpty ? nil : signals.ocrBlocks
                gtins = signals.gtins.isEmpty ? nil : signals.gtins
                visibleURL = signals.visibleURL
            }
        }

        let effectiveURL = sourceURL ?? visibleURL

        // Image bytes never leave the phone without consent.
        let imageBase64: String?
        if let uploadJPEG, hasConsent {
            imageBase64 = uploadJPEG.base64EncodedString()
        } else if imageData != nil && !hasConsent && effectiveURL == nil {
            throw OrchestratorError.consentRequired
        } else {
            imageBase64 = nil
        }

        return CaptureRequest(
            runID: runID,
            triggerSource: trigger,
            thumbnailFilename: thumbnailFilename,
            imageBase64: imageBase64,
            screenshotAspectRatio: aspectRatio,
            sourceURL: effectiveURL?.absoluteString,
            ocrBlocks: ocrBlocks,
            gtins: gtins,
            onDeviceHint: onDeviceHint(ocrBlocks: ocrBlocks, gtins: gtins, visibleURL: effectiveURL)
        )
    }

    /// Short deterministic hint summarising the on-device signals: recognised
    /// GTINs first, then the top OCR lines, then the visible URL.
    public static func onDeviceHint(ocrBlocks: [OcrBlock]?, gtins: [String]?, visibleURL: URL?) -> String? {
        var parts: [String] = []
        if let gtins, !gtins.isEmpty {
            parts.append("GTINs: " + gtins.joined(separator: ", "))
        }
        if let ocrBlocks, !ocrBlocks.isEmpty {
            let lines = ocrBlocks.map(\.text).filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            if !lines.isEmpty {
                let joined = lines.prefix(12).joined(separator: " | ")
                parts.append("OCR: " + String(joined.prefix(600)))
            }
        }
        if let visibleURL {
            parts.append("Visible URL: \(visibleURL.absoluteString)")
        }
        guard !parts.isEmpty else { return nil }
        return parts.joined(separator: "\n")
    }
}
