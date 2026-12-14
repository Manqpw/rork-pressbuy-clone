import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct ShareView: View {
    let extensionContext: NSExtensionContext?

    @State private var status = "Preparing the shared item…"
    @State private var detail = "PressBuy will identify the item and work out the landed total."
    @State private var finished = false
    @State private var failed = false

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Image(systemName: failed ? "exclamationmark.triangle" : "square.and.arrow.up")
                    .font(.largeTitle)
                Text(status)
                    .font(.headline)
                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if !finished {
                    ProgressView()
                }
                Spacer()
            }
            .padding(24)
            .frame(maxWidth: .infinity, alignment: .leading)
            .navigationTitle("PressBuy")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        extensionContext?.completeRequest(returningItems: nil)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        extensionContext?.completeRequest(returningItems: nil)
                    }
                    .disabled(!finished)
                }
            }
            .task { await start() }
        }
    }

    private func start() async {
        guard SessionTokenStore.isSignedIn else {
            failed = true
            finished = true
            status = "Sign in to PressBuy first"
            detail = "Open the PressBuy app, sign in, then share the item again."
            return
        }
        do {
            let payload = try await loadSharedItem()
            if payload.image != nil && !ConsentStore.hasAIConsent {
                failed = true
                finished = true
                status = "AI consent is needed"
                detail = "Open PressBuy and allow screenshot identification, then share the image again. Links can be shared without that consent."
                return
            }
            status = "Capturing — finding this item…"
            let request = try await CaptureRequestBuilder.build(
                imageData: payload.image,
                sourceURL: payload.url,
                trigger: .shareSheet,
                shouldStripSystemChrome: false
            )
            let response = try await OrchestratorClient.shared.submitCapture(request)
            finished = true
            status = "Capture started"
            detail = "PressBuy is checking \(response.contentState.title.isEmpty ? "your item" : response.contentState.title)."
        } catch {
            failed = true
            finished = true
            status = "This share could not be captured"
            detail = error.localizedDescription
        }
    }

    private func loadSharedItem() async throws -> (image: Data?, url: URL?) {
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        for item in items {
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    let value = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier)
                    if let url = value as? URL, url.scheme == "https" {
                        return (nil, url)
                    }
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    let value = try await provider.loadItem(forTypeIdentifier: UTType.image.identifier)
                    if let data = value as? Data { return (data, nil) }
                    if let url = value as? URL, let data = try? Data(contentsOf: url) { return (data, nil) }
                    if let image = value as? UIImage, let data = image.jpegData(compressionQuality: 0.9) { return (data, nil) }
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    let value = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier)
                    if let text = value as? String, let url = URL(string: text), url.scheme == "https" {
                        return (nil, url)
                    }
                }
            }
        }
        throw OrchestratorError.transport("No screenshot, photo or link was shared.")
    }
}
