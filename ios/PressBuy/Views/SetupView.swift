import SwiftUI

/// Setup tab: region and delivery defaults, spending thresholds, the pay-site
/// link, AI consent with withdrawal, the Action Button guide, sign-out and
/// account deletion.
struct SetupView: View {
    @Environment(AuthManager.self) private var auth
    @Environment(AppRouter.self) private var router

    @State private var profile: ShoppingProfile?
    @State private var isLoading = true
    @State private var isSaving = false
    @State private var saveTrigger = 0
    @State private var errorMessage: String?
    @State private var savedNote: String?

    @State private var countryCode = "AU"
    @State private var postalCode = ""
    @State private var maskedPaymentSummary = ""
    @State private var shippingSummary = ""
    @State private var autoBuyUndoMaxText = ""
    @State private var instantConfirmMaxText = ""
    @State private var includeClubPricing = false
    @State private var dryRunCheckout = true

    @State private var aiConsent = false
    @State private var isSavingConsent = false

    @State private var showDeleteConfirm = false
    @State private var isDeleting = false

    private let regions = ["AU", "GB", "US"]

    var body: some View {
        NavigationStack {
            ZStack {
                PB.canvas.ignoresSafeArea()
                content
            }
            .navigationTitle("Setup")
            .navigationBarTitleDisplayMode(.large)
            .task { await load() }
            .refreshable { await load() }
            .pbErrorAlert($errorMessage)
            .sensoryFeedback(.success, trigger: saveTrigger)
            .confirmationDialog(
                "Delete your account?",
                isPresented: $showDeleteConfirm,
                titleVisibility: .visible
            ) {
                Button("Delete account", role: .destructive) {
                    Task { await deleteAccount() }
                }
                Button("Keep my account", role: .cancel) {}
            } message: {
                Text("This permanently deletes your orders, profile and payment setup, and then your PressBuy account. This cannot be undone.")
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if isLoading && profile == nil {
            VStack(spacing: 14) {
                ProgressView()
                Text("Loading setup…")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if profile == nil {
                        errorCard
                    }
                    regionCard
                    defaultsCard
                    thresholdsCard
                    saveSection
                    paySiteCard
                    consentCard
                    actionButtonGuide
                    accountCard
                    legalCard
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private var errorCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Setup could not be loaded")
                .font(.headline)
                .foregroundStyle(PB.ink)
            Text(errorMessage ?? "Your saved defaults are unavailable right now.")
                .font(.subheadline)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Button("Try again") { Task { await load() } }
                .buttonStyle(PBOutlineButtonStyle())
                .frame(maxWidth: 200)
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var regionCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            PB.sectionLabel("Region")
            Picker("Region", selection: $countryCode) {
                ForEach(regions, id: \.self) { region in
                    Text(regionName(region)).tag(region)
                }
            }
            .pickerStyle(.segmented)
            TextField("Postal / ZIP code", text: $postalCode)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .font(.body)
                .padding(14)
                .background(PB.canvas, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(PB.hairline, lineWidth: 1))
            if let profile {
                Text("Prices are shown in \(profile.currencyCode). Changing region updates tax and duty rules for new captures.")
                    .font(.footnote)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var defaultsCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            PB.sectionLabel("Card & delivery defaults")
            fieldLabel("Card (as shown masked, e.g. Visa ••4242)")
            textField("Masked card summary", $maskedPaymentSummary)
            fieldLabel("Delivery (locker or street, e.g. AusPost Locker · 3207)")
            textField("Delivery summary", $shippingSummary)

            if let profile {
                VStack(alignment: .leading, spacing: 6) {
                    statusRow("Buyer profile on file", profile.hasBuyerProfile)
                    statusRow("Street fallback profile on file", profile.hasFallbackStreetProfile)
                    statusRow("Browser profile on file", profile.hasBrowserProfile)
                    statusRow("Payment credential on file", profile.hasOrderIntent)
                    statusRow("Zero-FX credential on file", profile.hasZeroFxOrderIntent)
                }
            }

            Toggle("Include club pricing where offered", isOn: $includeClubPricing)
                .font(.subheadline)
                .tint(PB.ink)
            Toggle("Dry-run checkout (simulated, no merchant contact)", isOn: $dryRunCheckout)
                .font(.subheadline)
                .tint(PB.ink)
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var thresholdsCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            PB.sectionLabel("Spending thresholds")
            fieldLabel("Auto-buy undo maximum")
            textField("Amount, e.g. 40.00", $autoBuyUndoMaxText)
                .keyboardType(.decimalPad)
            Text("At or below this amount, PressBuy buys immediately and gives you a short undo window.")
                .font(.footnote)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)

            fieldLabel("Instant confirm maximum")
            textField("Amount, e.g. 250.00", $instantConfirmMaxText)
                .keyboardType(.decimalPad)
            Text("Up to this amount, one tap on Confirm Buy completes the purchase. Above it, PressBuy asks again before spending.")
                .font(.footnote)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var saveSection: some View {
        VStack(spacing: 10) {
            Button("Save setup") {
                Task { await save() }
            }
            .buttonStyle(PBCapsuleButtonStyle(filled: PB.ink, foreground: .white))
            .disabled(isSaving)
            if isSaving {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Saving…")
                        .font(.footnote)
                        .foregroundStyle(PB.secondary)
                }
            } else if let savedNote {
                Text(savedNote)
                    .font(.footnote)
                    .foregroundStyle(PB.saving)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var paySiteCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            PB.sectionLabel("Pay site")
            Text("Card numbers, delivery addresses and payment credentials are entered on PressBuy's pay site, then vaulted by the payment provider. PressBuy never sees your card number.")
                .font(.subheadline)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Link(destination: PressBuyBackend.payWebURL) {
                Label("Set up card and delivery on the pay site", systemImage: "arrow.up.forward.square")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PB.ink)
            }
            .pbPressFeedback()
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var consentCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            PB.sectionLabel("AI consent")
            Toggle("Allow screenshots to be sent for identification", isOn: consentBinding)
                .font(.subheadline.weight(.semibold))
                .tint(PB.ink)
                .disabled(isSavingConsent)
            Text("When on, a screenshot or photo you capture is sent to PressBuy's AI vision provider only to identify the item. You can capture links without it, and withdrawing stops image captures until you allow it again.")
                .font(.footnote)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if isSavingConsent {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Saving consent…")
                        .font(.footnote)
                        .foregroundStyle(PB.secondary)
                }
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var consentBinding: Binding<Bool> {
        Binding(
            get: { aiConsent },
            set: { newValue in
                aiConsent = newValue
                Task { await saveConsent(newValue) }
            }
        )
    }

    private var actionButtonGuide: some View {
        VStack(alignment: .leading, spacing: 12) {
            PB.sectionLabel("Four ways to capture")
            guideRow(number: 1, title: "Action Button", body: "Press and hold the Action Button while an item is on screen. PressBuy captures the screen and starts the order.")
            guideRow(number: 2, title: "Share Sheet", body: "Share a screenshot or product link, then choose PressBuy. The image is sent uncropped, exactly as shared.")
            guideRow(number: 3, title: "Visual Intelligence", body: "Point the camera control at an item and choose PressBuy to capture it.")
            guideRow(number: 4, title: "In the Orders tab", body: "Choose a screenshot or photo, or paste a product link, and tap Start.")
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func guideRow(number: Int, title: String, body: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text("\(number)")
                .font(.subheadline.weight(.bold).monospacedDigit())
                .foregroundStyle(.white)
                .frame(width: 26, height: 26)
                .background(PB.ink, in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PB.ink)
                Text(body)
                    .font(.footnote)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
    }

    private var accountCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            PB.sectionLabel("Account")
            Button("Sign out") {
                Task { await auth.signOut() }
            }
            .buttonStyle(PBOutlineButtonStyle())
            Button("Delete account") { showDeleteConfirm = true }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.red)
                .disabled(isDeleting)
            if isDeleting {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Deleting account…")
                        .font(.footnote)
                        .foregroundStyle(PB.secondary)
                }
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var legalCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                router.sheet = .legal
            } label: {
                Label("Purchase terms and fine print", systemImage: "doc.text")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PB.ink)
            }
            .pbPressFeedback()
            Text(PressBuyLegalDisclosures.inlineCheckoutSummary)
                .font(.footnote)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Fields

    private func fieldLabel(_ text: String) -> some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .foregroundStyle(PB.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func textField(_ placeholder: String, _ text: Binding<String>) -> some View {
        TextField(placeholder, text: text)
            .font(.body)
            .padding(14)
            .background(PB.canvas, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(PB.hairline, lineWidth: 1))
    }

    private func statusRow(_ label: String, _ onFile: Bool) -> some View {
        HStack(spacing: 8) {
            Image(systemName: onFile ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(onFile ? PB.saving : PB.secondary)
                .font(.caption)
            Text(label)
                .font(.caption)
                .foregroundStyle(PB.secondary)
            Spacer()
            Text(onFile ? "On file" : "Not set")
                .font(.caption.weight(.semibold))
                .foregroundStyle(onFile ? PB.ink : PB.secondary)
        }
    }

    private func regionName(_ code: String) -> String {
        switch code {
        case "AU": return "Australia"
        case "GB": return "United Kingdom"
        case "US": return "United States"
        default: return code
        }
    }

    // MARK: - Loading / saving

    private func load() async {
        do {
            let fetched = try await OrchestratorClient.shared.fetchProfile()
            profile = fetched
            countryCode = fetched.countryCode.isEmpty ? "AU" : fetched.countryCode
            postalCode = fetched.postalCode
            maskedPaymentSummary = fetched.maskedPaymentSummary
            shippingSummary = fetched.shippingSummary
            autoBuyUndoMaxText = PBFormat.majorString(fetched.autoBuyUndoMaxMinor)
            instantConfirmMaxText = PBFormat.majorString(fetched.instantConfirmMaxMinor)
            includeClubPricing = fetched.includeClubPricing
            dryRunCheckout = fetched.dryRunCheckout
            aiConsent = ConsentStore.hasAIConsent || fetched.aiConsentAtEpochSec != nil
            if errorMessage != nil { errorMessage = nil }
        } catch {
            errorMessage = pbErrorMessage(error)
        }
        isLoading = false
    }

    private func save() async {
        guard !isSaving else { return }
        guard let autoMinor = PBFormat.parseMinor(autoBuyUndoMaxText),
              let instantMinor = PBFormat.parseMinor(instantConfirmMaxText)
        else {
            errorMessage = "Enter both spending thresholds as amounts, for example 40.00."
            return
        }
        guard instantMinor >= autoMinor else {
            errorMessage = "The instant-confirm maximum must be at least the auto-buy maximum."
            return
        }
        isSaving = true
        defer { isSaving = false }
        do {
            let patch = ShoppingProfilePatch(
                countryCode: countryCode,
                postalCode: postalCode.trimmingCharacters(in: .whitespaces),
                autoBuyUndoMaxMinor: autoMinor,
                instantConfirmMaxMinor: instantMinor,
                includeClubPricing: includeClubPricing,
                maskedPaymentSummary: maskedPaymentSummary.trimmingCharacters(in: .whitespaces),
                shippingSummary: shippingSummary.trimmingCharacters(in: .whitespaces),
                dryRunCheckout: dryRunCheckout
            )
            profile = try await OrchestratorClient.shared.updateProfile(patch)
            saveTrigger += 1
            savedNote = "Saved."
        } catch {
            errorMessage = pbErrorMessage(error)
        }
    }

    private func saveConsent(_ granted: Bool) async {
        guard !isSavingConsent else { return }
        isSavingConsent = true
        defer { isSavingConsent = false }
        do {
            _ = try await OrchestratorClient.shared.updateProfile(ShoppingProfilePatch(aiConsent: granted))
            ConsentStore.setAIConsent(granted)
            saveTrigger += 1
        } catch {
            aiConsent = ConsentStore.hasAIConsent
            errorMessage = pbErrorMessage(error)
        }
    }

    private func deleteAccount() async {
        guard !isDeleting else { return }
        isDeleting = true
        defer { isDeleting = false }
        do {
            try await OrchestratorClient.shared.deleteAccount()
            ConsentStore.setAIConsent(false)
            await auth.signOut()
        } catch {
            errorMessage = pbErrorMessage(error)
        }
    }
}
