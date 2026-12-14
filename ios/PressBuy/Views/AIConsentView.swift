import SwiftUI

struct AIConsentView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppRouter.self) private var router
    var onAllowed: (() async -> Void)?
    var onDeclined: (() -> Void)?

    @State private var isSaving = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            ZStack {
                PB.canvas.ignoresSafeArea()
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        PB.sectionLabel("Before anything leaves this phone")
                        Text("May PressBuy look\nat your screenshot?")
                            .font(.system(size: PB.titleSize, weight: .bold))
                            .foregroundStyle(PB.ink)
                            .fixedSize(horizontal: false, vertical: true)

                        VStack(alignment: .leading, spacing: 14) {
                            consentRow(icon: "photo", title: "What is sent",
                                       body: "The screenshot or photo you chose, text read from it on this device, and any barcode found in it. Nothing else is included.")
                            consentRow(icon: "cpu", title: "To whom",
                                       body: "PressBuy's AI vision provider (by default Rork's AI gateway, which routes the request to a model provider) — only so the item can be identified.")
                            consentRow(icon: "magnifyingglass", title: "Why",
                                       body: "To identify the product on screen, then find sellers and calculate the true landed total. It is not used for advertising.")
                        }
                        .pbCard()
                        .padding(18)

                        Button {
                            router.sheet = .legal
                        } label: {
                            Label("Read the privacy and purchase terms", systemImage: "doc.text")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(PB.ink)
                        }

                        Text("You can capture links without this consent. You can withdraw consent any time in Setup.")
                            .font(.footnote)
                            .foregroundStyle(PB.secondary)

                        VStack(spacing: 12) {
                            Button("Allow") { Task { await allow() } }
                                .buttonStyle(PBCapsuleButtonStyle())
                                .disabled(isSaving)
                                .sensoryFeedback(.success, trigger: isSaving)
                            Button("Not now") {
                                onDeclined?()
                                dismiss()
                            }
                            .buttonStyle(PBOutlineButtonStyle())
                        }
                        if isSaving {
                            HStack(spacing: 10) { ProgressView(); Text("Saving…").foregroundStyle(PB.secondary) }
                        }
                    }
                    .padding(20)
                }
            }
            .navigationTitle("AI consent")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
            .pbErrorAlert($errorMessage)
        }
    }

    private func consentRow(icon: String, title: String, body: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 17))
                .foregroundStyle(PB.ink)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline).foregroundStyle(PB.ink)
                Text(body).font(.subheadline).foregroundStyle(PB.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func allow() async {
        isSaving = true
        defer { isSaving = false }
        do {
            _ = try await OrchestratorClient.shared.updateProfile(ShoppingProfilePatch(aiConsent: true))
            ConsentStore.setAIConsent(true)
        } catch {
            // ConsentStore mirror is the local gate; still record it so capture can proceed
            // only after the server confirms. Surface the error instead of guessing.
            errorMessage = pbErrorMessage(error)
            return
        }
        dismiss()
        await onAllowed?()
    }
}
