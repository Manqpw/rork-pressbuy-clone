import AuthenticationServices
import SwiftUI

// MARK: - 3DS / approval sheet

struct ThreeDSAndApprovalSheet: View {
    let runID: String
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    @State private var detail: OrderDetailResponse?
    @State private var isLoading = true
    @State private var isBusy = false
    @State private var errorMessage: String?
    @State private var statusMessage: String?
    @State private var actionTrigger = 0
    @State private var didOpenBrowser = false
    @State private var authSession: ASWebAuthenticationSession?

    var body: some View {
        NavigationStack {
            ZStack {
                PB.canvas.ignoresSafeArea()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if isLoading && detail == nil {
                            HStack(spacing: 12) { ProgressView(); Text("Loading…").foregroundStyle(PB.secondary) }
                        } else if let detail {
                            content(detail)
                        } else {
                            Text("This order could not be loaded.")
                                .font(.headline).foregroundStyle(PB.ink)
                            if let errorMessage {
                                Text(errorMessage).font(.subheadline).foregroundStyle(PB.secondary)
                            }
                            Button("Try again") { Task { await load() } }
                                .buttonStyle(PBOutlineButtonStyle())
                        }
                        if let statusMessage {
                            Text(statusMessage).font(.footnote).foregroundStyle(PB.secondary)
                        }
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .navigationTitle("Verification")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { authSession?.cancel(); dismiss() }
                }
            }
            .task { await load() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active, didOpenBrowser {
                    didOpenBrowser = false
                    Task { await reconcile() }
                }
            }
            .pbErrorAlert($errorMessage)
            .sensoryFeedback(.success, trigger: actionTrigger)
        }
    }

    @ViewBuilder
    private func content(_ detail: OrderDetailResponse) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            if !detail.productTitle.isEmpty {
                Text(detail.productTitle).font(.title3.weight(.bold)).foregroundStyle(PB.ink)
            }
            Text(detail.priceDisplay).font(.system(size: 34, weight: .bold)).monospacedDigit().foregroundStyle(PB.ink)
            PBPhaseBadge(phase: detail.phase, escalationKind: detail.actionBanner?.kind)
            if let banner = detail.actionBanner {
                bannerCard(banner)
            } else if detail.phase == .needsAction {
                Text("Action is needed to continue this order.").font(.body).foregroundStyle(PB.secondary)
            } else {
                Text("No action is currently needed for this order.").font(.body).foregroundStyle(PB.secondary)
            }

            if let url = validatedApprovalURL(detail) {
                Button("Open bank verification") { openBrowser(url) }
                    .buttonStyle(PBCapsuleButtonStyle(filled: PB.vermilion, foreground: .white))
                    .disabled(isBusy)
                Text("Verification opens in your bank's secure browser session. PressBuy never sees card numbers or codes.")
                    .font(.footnote).foregroundStyle(PB.secondary)
            } else if detail.phase == .needsAction {
                Label("No verified bank link is available for this order yet.", systemImage: "shield.slash")
                    .font(.subheadline).foregroundStyle(PB.caution)
            }

            if needsApproval(detail) {
                Button("Approve updated total") { Task { await approve() } }
                    .buttonStyle(PBCapsuleButtonStyle(filled: PB.vermilion, foreground: .white))
                    .disabled(isBusy)
            }

            Button("I've finished — check status") { Task { await reconcile() } }
                .buttonStyle(PBOutlineButtonStyle())
                .disabled(isBusy)

            if isBusy { HStack(spacing: 10) { ProgressView(); Text("Working…").foregroundStyle(PB.secondary) } }
        }
    }

    private func bannerCard(_ banner: ActionBanner) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(banner.title).font(.headline).foregroundStyle(PB.caution)
            Text(banner.body).font(.subheadline).foregroundStyle(PB.ink).fixedSize(horizontal: false, vertical: true)
        }
        .pbCard(PB.caution.opacity(0.10))
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func needsApproval(_ detail: OrderDetailResponse) -> Bool {
        switch detail.actionBanner?.kind {
        case .priceDrift, .spendingLimit: return true
        default: return detail.phase == .needsAction && detail.actionBanner?.kind == nil
        }
    }

    private func validatedApprovalURL(_ detail: OrderDetailResponse) -> URL? {
        // Bank/3DS approval URLs arrive server-side in sealedSessionURL; the
        // validator accepts https hosts without credentials/IP literals there.
        // Fall back to the banner URL only when it is https, never a pressbuy:// link.
        if let raw = detail.sealedSessionURL, let url = SealedURLValidator.validateApprovalURL(raw) { return url }
        if let raw = detail.actionBanner?.ctaURL, raw.hasPrefix("https://") {
            return SealedURLValidator.validateApprovalURL(raw)
        }
        return nil
    }

    private func openBrowser(_ url: URL) {
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: PressBuyConstants.urlScheme) { _, error in
            // canceledLogin (user returned) and success both reconcile server-side.
            _ = error
            Task { @MainActor in await reconcile() }
        }
        session.prefersEphemeralWebBrowserSession = false
        authSession = session
        didOpenBrowser = true
        _ = session.start()
    }

    private func load() async {
        do { detail = try await OrchestratorClient.shared.fetchOrderDetail(runID: runID) }
        catch { errorMessage = pbErrorMessage(error) }
        isLoading = false
    }

    private func approve() async {
        guard !isBusy else { return }
        isBusy = true; defer { isBusy = false }
        do {
            detail = try await OrchestratorClient.shared.approveEscalation(runID: runID)
            actionTrigger += 1
            statusMessage = "Approved. The order will continue at the updated total."
            if detail?.phase != .needsAction { dismiss() }
        } catch { errorMessage = pbErrorMessage(error) }
    }

    private func reconcile() async {
        guard !isBusy else { return }
        isBusy = true; defer { isBusy = false }
        do {
            detail = try await OrchestratorClient.shared.reconcile(runID: runID)
            actionTrigger += 1
            statusMessage = detail?.phase == .needsAction ? "Still waiting for verification." : "Verification received."
            if detail?.phase != .needsAction { dismiss() }
        } catch { errorMessage = pbErrorMessage(error) }
    }
}

// MARK: - Pick the item (disambiguation)

struct MultiItemDisambiguationSheet: View {
    let runID: String
    @Environment(\.dismiss) private var dismiss

    @State private var detail: OrderDetailResponse?
    @State private var isLoading = true
    @State private var isBusy = false
    @State private var errorMessage: String?
    @State private var actionTrigger = 0

    var body: some View {
        NavigationStack {
            ZStack {
                PB.canvas.ignoresSafeArea()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if isLoading && detail == nil {
                            HStack(spacing: 12) { ProgressView(); Text("Loading items…").foregroundStyle(PB.secondary) }
                        } else if let detail {
                            if detail.candidates.isEmpty {
                                Text("No items to pick from yet.")
                                    .font(.headline).foregroundStyle(PB.ink)
                                Text("PressBuy is still identifying the items in your capture.")
                                    .font(.subheadline).foregroundStyle(PB.secondary)
                            } else {
                                Text("Which item did you mean?")
                                    .font(.system(size: PB.titleSize, weight: .bold))
                                    .foregroundStyle(PB.ink)
                                Text("Tap a numbered item on the screenshot, or choose from the list.")
                                    .font(.subheadline).foregroundStyle(PB.secondary)
                                annotatedScreenshot(detail)
                                candidateList(detail)
                            }
                        } else {
                            Text("This order could not be loaded.")
                                .font(.headline).foregroundStyle(PB.ink)
                            Button("Try again") { Task { await load() } }
                                .buttonStyle(PBOutlineButtonStyle())
                        }
                        if isBusy { HStack(spacing: 10) { ProgressView(); Text("Selecting…").foregroundStyle(PB.secondary) } }
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .navigationTitle("Pick the item")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
            .task { await load() }
            .pbErrorAlert($errorMessage)
            .sensoryFeedback(.success, trigger: actionTrigger)
        }
    }

    private func annotatedScreenshot(_ detail: OrderDetailResponse) -> some View {
        GeometryReader { geo in
            let width = geo.size.width
            let aspect = detail.screenshotAspectRatio.flatMap { $0 > 0 ? $0 : nil } ?? 0.462
            let height = min(width / aspect, 560)
            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: 18, style: .continuous).fill(PB.hairline.opacity(0.35))
                if let ui = ThumbnailStore.loadThumbnail(filename: detail.thumbnailFilename) {
                    Image(uiImage: ui).resizable().scaledToFill()
                        .frame(width: width, height: height).clipped()
                } else {
                    Image(systemName: "photo").foregroundStyle(PB.secondary)
                        .frame(width: width, height: height)
                }
                ForEach(detail.candidates) { candidate in
                    let rect = candidate.normalizedRect
                    let isDigital = candidate.goodsClassification == .digitalInAppContent
                    Button {
                        if !isDigital { Task { await select(candidate) } }
                    } label: {
                        ZStack(alignment: .topLeading) {
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(isDigital ? PB.secondary : PB.ink, lineWidth: 2)
                                .background((isDigital ? PB.secondary : PB.caution).opacity(0.18), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            Text("\(candidate.index + 1)")
                                .font(.caption.weight(.bold).monospacedDigit())
                                .foregroundStyle(.white)
                                .frame(width: 22, height: 22)
                                .background(isDigital ? PB.secondary : PB.ink, in: Circle())
                                .offset(x: -6, y: -6)
                            if isDigital {
                                Label("Not purchasable", systemImage: "lock.fill")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundStyle(PB.secondary)
                                    .padding(6)
                            }
                        }
                        .frame(width: max(38, rect.width * width), height: max(28, rect.height * height))
                    }
                    .disabled(isDigital || isBusy)
                    .offset(x: rect.origin.x * width, y: rect.origin.y * height)
                    .pbPressFeedback()
                }
            }
            .frame(width: width, height: height)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .frame(height: 560)
    }

    private func candidateList(_ detail: OrderDetailResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(detail.candidates) { candidate in
                let isDigital = candidate.goodsClassification == .digitalInAppContent
                Button {
                    if !isDigital { Task { await select(candidate) } }
                } label: {
                    HStack(spacing: 12) {
                        Text("\(candidate.index + 1)")
                            .font(.subheadline.weight(.bold).monospacedDigit())
                            .foregroundStyle(.white)
                            .frame(width: 28, height: 28)
                            .background(isDigital ? PB.secondary : PB.ink, in: Circle())
                        VStack(alignment: .leading, spacing: 2) {
                            Text(candidate.title).font(.subheadline.weight(.semibold)).foregroundStyle(PB.ink).lineLimit(2)
                            if let price = candidate.fromPriceDisplay {
                                Text(price).font(.caption.monospacedDigit()).foregroundStyle(PB.secondary)
                            }
                            if isDigital {
                                Label("Digital content — not purchasable through PressBuy", systemImage: "lock.fill")
                                    .font(.caption.weight(.semibold)).foregroundStyle(PB.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        Spacer(minLength: 0)
                        if !isDigital { Image(systemName: "chevron.right").foregroundStyle(PB.secondary).font(.caption.weight(.bold)) }
                    }
                    .pbCard()
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .disabled(isDigital || isBusy)
                .opacity(isDigital ? 0.65 : 1)
                .pbPressFeedback()
            }
            Text("PressBuy only buys physical goods and services used outside the app.")
                .font(.footnote).foregroundStyle(PB.secondary)
        }
    }

    private func load() async {
        do { detail = try await OrchestratorClient.shared.fetchOrderDetail(runID: runID) }
        catch { errorMessage = pbErrorMessage(error) }
        isLoading = false
    }

    private func select(_ candidate: DisambiguationCandidate) async {
        guard !isBusy else { return }
        isBusy = true; defer { isBusy = false }
        do {
            detail = try await OrchestratorClient.shared.selectCandidate(runID: runID, candidateID: candidate.id)
            actionTrigger += 1
            dismiss()
        } catch { errorMessage = pbErrorMessage(error) }
    }
}

// MARK: - Legal fine print

struct LegalFinePrintSheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ZStack {
                PB.canvas.ignoresSafeArea()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        Text(PressBuyLegalDisclosures.inlineCheckoutSummary)
                            .font(.subheadline).foregroundStyle(PB.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        ForEach(PressBuyLegalDisclosures.allSections) { section in
                            VStack(alignment: .leading, spacing: 8) {
                                Text(section.title).font(.headline).foregroundStyle(PB.ink)
                                    .fixedSize(horizontal: false, vertical: true)
                                Text(section.body).font(.subheadline).foregroundStyle(PB.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .pbCard()
                            .padding(18)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .navigationTitle("Terms & fine print")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }
}
