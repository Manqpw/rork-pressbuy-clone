import CoreGraphics
import Foundation
import ImageIO
import UIKit

/// Errors raised while turning a screenshot into an upload JPEG and a thumbnail.
public nonisolated enum ThumbnailStoreError: Error, Sendable, LocalizedError {
    case undecodableImage
    case encodingFailed

    public var errorDescription: String? {
        switch self {
        case .undecodableImage: return "The captured image could not be read."
        case .encodingFailed: return "The captured image could not be encoded."
        }
    }
}

/// Stores screen captures in the App Group container for the Live Activity,
/// the order list and server-side vision work.
///
/// `processScreenshot` decodes once, optionally crops the status-bar and
/// home-indicator bands of a full device screenshot, downscales the result to a
/// JPEG whose longest side is at most 1280 px for upload, and writes a small
/// thumbnail (longest side 320 px) with `.completeUntilFirstUserAuthentication`
/// protection. Gallery photos and share-sheet images pass
/// `shouldStripSystemChrome: false` and are never cropped.
public nonisolated enum ThumbnailStore {
    public static let uploadMaxLongestSide: CGFloat = 1_280
    public static let thumbnailMaxLongestSide: CGFloat = 320

    /// The filename a run's thumbnail is stored under.
    public static func filename(forRunID runID: String) -> String {
        "\(sanitizedRunID(runID)).jpg"
    }

    static func sanitizedRunID(_ runID: String) -> String {
        let allowed: Set<Character> = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
        let cleaned = String(runID.map { allowed.contains($0) ? $0 : "-" })
        return cleaned.isEmpty ? "run" : cleaned
    }

    /// Processes one capture. CPU-heavy work runs in a `@concurrent` function.
    public static func processScreenshot(
        imageData: Data,
        runID: String,
        shouldStripSystemChrome: Bool
    ) async throws -> (thumbnailFilename: String, uploadJPEG: Data, aspectRatio: Double) {
        try await processScreenshotConcurrently(
            imageData: imageData,
            runID: runID,
            shouldStripSystemChrome: shouldStripSystemChrome
        )
    }

    @concurrent
    public static func processScreenshotConcurrently(
        imageData: Data,
        runID: String,
        shouldStripSystemChrome: Bool
    ) async throws -> (thumbnailFilename: String, uploadJPEG: Data, aspectRatio: Double) {
        guard let source = CGImageSourceCreateWithData(imageData as CFData, nil),
              let decoded = CGImageSourceCreateImageAtIndex(source, 0, nil)
        else { throw ThumbnailStoreError.undecodableImage }

        let cropped: CGImage
        if shouldStripSystemChrome {
            let safeRect = chromeSafeRect(width: decoded.width, height: decoded.height)
            cropped = decoded.cropping(to: safeRect) ?? decoded
        } else {
            cropped = decoded
        }

        let aspectRatio = cropped.height > 0 ? Double(cropped.width) / Double(cropped.height) : 1.0
        let uploadJPEG = try jpegData(from: cropped, maxLongestSide: Self.uploadMaxLongestSide, quality: 0.82)
        let thumbnailJPEG = try jpegData(from: cropped, maxLongestSide: Self.thumbnailMaxLongestSide, quality: 0.7)

        let filename = filename(forRunID: runID)
        let destination = thumbnailURL(filename: filename) ?? AppGroupPaths.thumbnailDirectory.appendingPathComponent(filename)
        try AppGroupPaths.writeProtected(thumbnailJPEG, to: destination)
        return (thumbnailFilename: filename, uploadJPEG: uploadJPEG, aspectRatio: aspectRatio)
    }

    /// The rect left after removing the status-bar band (top ~6% of the height)
    /// and the home-indicator band (bottom ~3%).
    public static func chromeSafeRect(width: Int, height: Int) -> CGRect {
        guard width > 0, height > 0 else { return .zero }
        let topInset = max(1, Int(Double(height) * 0.06))
        let bottomInset = max(1, Int(Double(height) * 0.03))
        let safeHeight = max(1, height - topInset - bottomInset)
        return CGRect(x: 0, y: topInset, width: width, height: safeHeight)
    }

    /// Writes a cropped, resized thumbnail for `runID` and returns its filename.
    /// `normalizedCropRect` is in 0...1 image coordinates with a top-left origin;
    /// nil crops nothing.
    @discardableResult
    public static func saveCroppedThumbnail(
        imageData: Data,
        runID: String,
        normalizedCropRect: CGRect? = nil
    ) throws -> String {
        guard let source = CGImageSourceCreateWithData(imageData as CFData, nil),
              let decoded = CGImageSourceCreateImageAtIndex(source, 0, nil)
        else { throw ThumbnailStoreError.undecodableImage }

        var image = decoded
        if let rect = normalizedCropRect {
            let pixelRect = CGRect(
                x: rect.origin.x * CGFloat(decoded.width),
                y: rect.origin.y * CGFloat(decoded.height),
                width: rect.width * CGFloat(decoded.width),
                height: rect.height * CGFloat(decoded.height)
            ).integral.intersection(CGRect(x: 0, y: 0, width: decoded.width, height: decoded.height))
            if !pixelRect.isNull, pixelRect.width >= 1, pixelRect.height >= 1,
               let cropped = decoded.cropping(to: pixelRect) {
                image = cropped
            }
        }

        let thumbnailJPEG = try jpegData(from: image, maxLongestSide: Self.thumbnailMaxLongestSide, quality: 0.7)
        let filename = filename(forRunID: runID)
        let destination = thumbnailURL(filename: filename) ?? AppGroupPaths.thumbnailDirectory.appendingPathComponent(filename)
        try AppGroupPaths.writeProtected(thumbnailJPEG, to: destination)
        return filename
    }

    public static func thumbnailURL(filename: String) -> URL? {
        let base = filename.split(separator: "/").last.map(String.init) ?? filename
        guard !base.isEmpty else { return nil }
        return AppGroupPaths.thumbnailDirectory.appendingPathComponent(base)
    }

    /// Loads a thumbnail memory-mapped where possible and hands back a
    /// display-ready image, keeping decoded bitmaps out of the widget budget.
    public static func loadThumbnail(filename: String) -> UIImage? {
        guard let url = thumbnailURL(filename: filename) else { return nil }
        guard let data = try? Data(contentsOf: url, options: [.mappedIfSafe]),
              let image = UIImage(data: data)
        else { return nil }
        return image.preparingForDisplay()
    }

    /// Deletes thumbnails older than `retentionSeconds` (default 7 days), except
    /// those whose filename belongs to a run in `activeRunIDs`.
    public static func purgeExpired(
        activeRunIDs: Set<String>,
        now: Date = Date(),
        retentionSeconds: TimeInterval = PressBuyConstants.thumbnailRetentionSeconds
    ) {
        let directory = AppGroupPaths.thumbnailDirectory
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else { return }

        let activeNames = Set(activeRunIDs.map { filename(forRunID: $0) })
        let cutoff = now.addingTimeInterval(-retentionSeconds)
        for url in entries {
            guard !activeNames.contains(url.lastPathComponent) else { continue }
            guard let values = try? url.resourceValues(forKeys: [.contentModificationDateKey]),
                  let modified = values.contentModificationDate,
                  modified < cutoff
            else { continue }
            try? FileManager.default.removeItem(at: url)
        }
    }

    private static func jpegData(from image: CGImage, maxLongestSide: CGFloat, quality: CGFloat) throws -> Data {
        let resized = resize(image, maxLongestSide: maxLongestSide)
        let uiImage = UIImage(cgImage: resized)
        guard let data = uiImage.jpegData(compressionQuality: quality) else {
            throw ThumbnailStoreError.encodingFailed
        }
        return data
    }

    private static func resize(_ image: CGImage, maxLongestSide: CGFloat) -> CGImage {
        let longest = max(CGFloat(image.width), CGFloat(image.height))
        guard longest > maxLongestSide, longest > 0 else { return image }
        let scale = maxLongestSide / longest
        let targetSize = CGSize(
            width: max(1, (CGFloat(image.width) * scale).rounded()),
            height: max(1, (CGFloat(image.height) * scale).rounded())
        )
        let renderer = UIGraphicsImageRenderer(size: targetSize)
        let rendered = renderer.image { _ in
            UIImage(cgImage: image).draw(in: CGRect(origin: .zero, size: targetSize))
        }
        return rendered.cgImage ?? image
    }
}
