import CoreGraphics
import Foundation
import ImageIO
import UIKit
import Vision

/// On-device signals extracted from a capture before upload: OCR text with
/// normalised top-left boxes, retail barcodes, the Vision attention saliency
/// crop rect, and any URL visible in the address bar or page.
///
/// Everything here is `@concurrent nonisolated` async work returning `Sendable`
/// values, so callers on the main actor never block on Vision.
public nonisolated enum ScreenSignalExtractor {
    public nonisolated struct Signals: Sendable {
        public let ocrBlocks: [OcrBlock]
        public let gtins: [String]
        public let visibleURL: URL?
        public let saliencyCropRect: CGRect?

        public init(ocrBlocks: [OcrBlock], gtins: [String], visibleURL: URL?, saliencyCropRect: CGRect?) {
            self.ocrBlocks = ocrBlocks
            self.gtins = gtins
            self.visibleURL = visibleURL
            self.saliencyCropRect = saliencyCropRect
        }
    }

    /// Runs OCR, barcode detection and the URL scan over one image's bytes.
    public static func extractSignals(imageData: Data) async throws -> Signals {
        async let blocks = recognizeText(imageData: imageData)
        async let codes = detectBarcodes(imageData: imageData)
        let ocrBlocks = try await blocks
        let gtins = try await codes
        return Signals(
            ocrBlocks: ocrBlocks,
            gtins: gtins,
            visibleURL: detectVisibleURL(in: ocrBlocks),
            saliencyCropRect: try await saliencyCropRect(imageData: imageData)
        )
    }

    /// Accurate OCR. Boxes are normalised 0...1 with a top-left origin, matching
    /// `OcrBlock` and the backend contract.
    @concurrent
    public static func recognizeText(imageData: Data) async throws -> [OcrBlock] {
        guard let cgImage = decodedCGImage(from: imageData) else { return [] }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        try handler.perform([request])
        guard let observations = request.results else { return [] }
        return observations.compactMap { observation -> OcrBlock? in
            guard let candidate = observation.topCandidates(1).first else { return nil }
            let box = observation.boundingBox
            return OcrBlock(
                text: candidate.string,
                x: Double(box.origin.x),
                y: Double(1 - box.origin.y - box.height),
                width: Double(box.width),
                height: Double(box.height)
            )
        }
    }

    /// Retail barcodes (EAN-8, EAN-13, UPC-E and GTIN-14 / ITF-14 payloads).
    @concurrent
    public static func detectBarcodes(imageData: Data) async throws -> [String] {
        guard let cgImage = decodedCGImage(from: imageData) else { return [] }
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.ean8, .ean13, .upce, .itf14]
        let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        try handler.perform([request])
        guard let observations = request.results else { return [] }
        var payloads: [String] = []
        for observation in observations {
            guard let payload = observation.payloadStringValue, !payload.isEmpty else { continue }
            if !payloads.contains(payload) { payloads.append(payload) }
        }
        return payloads
    }

    /// The attention saliency rect, normalised with a top-left origin, or nil
    /// when Vision reports no salient region.
    @concurrent
    public static func saliencyCropRect(imageData: Data) async throws -> CGRect? {
        guard let cgImage = decodedCGImage(from: imageData) else { return nil }
        let request = VNGenerateAttentionBasedSaliencyImageRequest()
        let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        try handler.perform([request])
        guard let observation = request.results?.first,
              let salient = observation.salientObjects?.first
        else { return nil }
        let box = salient.boundingBox
        return CGRect(
            x: box.origin.x,
            y: 1 - box.origin.y - box.height,
            width: box.width,
            height: box.height
        )
    }

    /// First visible http/https URL found in OCR text (address-bar URLs).
    public static func detectVisibleURL(in blocks: [OcrBlock]) -> URL? {
        let text = blocks.map(\.text).joined(separator: "\n")
        return detectVisibleURL(inText: text)
    }

    public static func detectVisibleURL(inText text: String) -> URL? {
        guard !text.isEmpty,
              let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        else { return nil }
        let range = NSRange(text.startIndex..., in: text)
        for match in detector.matches(in: text, options: [], range: range) {
            guard let url = match.url,
                  let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https",
                  url.host != nil
            else { continue }
            return url
        }
        return nil
    }

    private static func decodedCGImage(from imageData: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(imageData as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }
}
