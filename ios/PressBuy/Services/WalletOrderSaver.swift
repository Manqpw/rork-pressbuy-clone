import Foundation

#if canImport(FinanceKit)
import FinanceKit
#endif

import Foundation

/// Outcome of handing a signed `.order` archive to Apple Wallet.
nonisolated enum WalletSaveOutcome: Sendable {
    case savedViaFinanceKit
    case fallbackFileURL(URL)
}

/// Saves a signed Apple Wallet order archive through FinanceKit when the
/// orders data type is available and the user has authorised FinanceKit;
/// otherwise stages the archive as a `.order` file in the temporary
/// directory for QuickLook / the share sheet (SPEC S5.3). FinanceKit API
/// names verified against developer.apple.com: `FinanceStore.isDataAvailable`,
/// `FinanceStore.shared.authorizationStatus()`,
/// `FinanceStore.shared.requestAuthorization()`,
/// `FinanceStore.shared.saveOrder(signedArchive:)`.
enum WalletOrderSaver {
    static func saveOrStageOrderArchive(runID: String, archiveData: Data) async throws -> WalletSaveOutcome {
        #if canImport(FinanceKit)
        if FinanceStore.isDataAvailable(.orders) {
            do {
                var status = try await FinanceStore.shared.authorizationStatus()
                if status == .notDetermined {
                    status = try await FinanceStore.shared.requestAuthorization()
                }
                if status == .authorized {
                    _ = try await FinanceStore.shared.saveOrder(signedArchive: archiveData)
                    return .savedViaFinanceKit
                }
            } catch {
                // No managed entitlement yet, or the store is unavailable:
                // fall through to the staged file below.
            }
        }
        #endif

        let cleanID = (runID as NSString).lastPathComponent
        let fileURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("\(cleanID).order")
        try archiveData.write(to: fileURL, options: [.atomic])
        return .fallbackFileURL(fileURL)
    }
}
