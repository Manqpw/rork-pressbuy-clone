import SwiftUI

/// Detailed order screen — the single source of truth for a run. Kept live by
/// the server-sent detail stream with reconnect, and a plain fetch fallback.
struct DetailedOrderView: View {
    let runID: String

    @Environment(AppRouter.self) private var router

    @State private var detail: OrderDetailResponse?
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var isBusy = false
    @State private var actionTrigger = 0
    @State private var showCancelConfirm = false
    @State private var walletFallbackURL: URL?
    @State private var walletStatus: String?

    var body: some View {
        ZStack {
            PB.canvas.ignoresSafeArea()
            if let detail {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        hero(detail)
                        if detail.phase == .scanning {
                            Button("Finish pricing") {
                                Task { await perform { try await OrchestratorClient.shared.resumePricing(runID: runID) } }
                            }
                            .buttonStyle(PBCapsuleButtonStyle(filled: PB.ink, foreground: .white))
                            .disabled(isBusy)
                        }
                        if let banner = detail.actionBanner, detail.phase == .needsAction {
                            actionBanner(detail, banner)
                        }
                        configurationCard(detail)
                        landedCostCard(detail)
                        OrderVariationsView(detail: detail, isBusy: isBusy) { axis, option in
                            Task { await selectVariation(axis, option: option) }
                        }
                        OrderSellerGroupsView(detail: detail, isBusy: isBusy) { offer in
                            Task { await selectSeller(offer) }
                        }
                        OrderTimelineView(events: detail.timeline)
                        liveWindowCard(detail)
                        walletCard(detail)
                        if detail.dryRun {
                            simulateCard(detail)
                        }
                        confirmCancel(detail)
                        legalSection
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else if isLoading {
                VStack(spacing: 14) {
                    ProgressView()
                    Text("Loading this order…")
                        .font(.subheadline)
                        .foregroundStyle(PB.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                VStack(alignment: .leading, spacing: 14) {
                    Image(systemName: "exclamationmark.triangle")
                        .font(.system(size: 28))
                        .foregroundStyle(PB.caution)
                    Text("This order could not be loaded")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(PB.ink)
                    if let errorMessage {
                        Text(errorMessage)
                            .font(.body)
                            .foregroundStyle(PB.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Button("Try again") { Task { await loadInitial() } }
                        .buttonStyle(PBOutlineButtonStyle())
                        .frame(maxWidth: 220)
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .navigationTitle(detail.map { "Order" } ?? "Order")
        .navigationBarTitleDisplayMode(.inline)
        .task { await runLiveLoop() }
        .pbErrorAlert($errorMessage)
        .sensoryFeedback(.success, trigger: actionTrigger)
        .quickLookPreview($walletFallbackURL)
        .confirmationDialog(
            "Cancel this order?",
            isPresented: $showCancelConfirm,
            titleVisibility: .visible
        ) {
            Button("Cancel order", role: .destructive) {
                Task { await perform { try await OrchestratorClient.shared.cancelOrder(runID: runID) } }
            }
            Button("Keep order", role: .cancel) {}
        } message: {
            Text(detail?.cancellationPolicyNote ?? "Cancellation after merchant submission is not guaranteed.")
        }
    }

    // MARK: - Sections

    private func hero(_ detail: OrderDetailResponse) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 14) {
                PBThumbnail(filename: detail.thumbnailFilename, productImageURL: detail.productImageURL, size: 76, corner: 16)
                VStack(alignment: .leading, spacing: 4) {
                    PBPhaseBadge(phase: detail.phase, escalationKind: detail.actionBanner?.kind)
                    if detail.dryRun {
                        Text("DRY RUN — simulated checkout, no merchant contacted")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(PB.caution)
                    }
                    if let number = detail.orderConfirmationNumber, !number.isEmpty {
                        Text("Order \(number)")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(PB.secondary)
                    }
                }
                Spacer(minLength: 0)
            }

            if !detail.brandName.isEmpty {
                PB.sectionLabel(detail.brandName)
            }
            Text(detail.productTitle)
                .font(.system(size: 26, weight: .bold))
                .foregroundStyle(PB.ink)
                .fixedSize(horizontal: false, vertical: true)

            Text(detail.selectedOutVendorText)
                .font(.subheadline)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)

            PB.sectionLabel("Landed total")
            Text(detail.priceDisplay)
                .font(.system(size: PB.heroTotalSize, weight: .bold))
                .monospacedDigit()
                .foregroundStyle(PB.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.55)
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func actionBanner(_ detail: OrderDetailResponse, _ banner: ActionBanner) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(banner.title, systemImage: "exclamationmark.triangle.fill")
                .font(.headline)
                .foregroundStyle(PB.caution)
            Text(banner.body)
                .font(.subheadline)
                .foregroundStyle(PB.ink)
                .fixedSize(horizontal: false, vertical: true)
            Button(banner.ctaLabel) {
                openBanner(detail, banner)
            }
            .buttonStyle(PBCapsuleButtonStyle(filled: PB.ink, foreground: .white))
            .pbPressFeedback()
        }
        .pbCard(PB.caution.opacity(0.10))
        .overlay(
            RoundedRectangle(cornerRadius: PB.cardCorner, style: .continuous)
                .stroke(PB.caution.opacity(0.55), lineWidth: 1.5)
        )
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func openBanner(_ detail: OrderDetailResponse, _ banner: ActionBanner) {
        switch banner.kind {
        case .threeDSChallenge:
            router.sheet = .threeDS(runID: detail.runID)
        case .disambiguate:
            router.sheet = .disambiguate(runID: detail.runID)
        case .priceDrift, .spendingLimit, .protectedInput:
            router.sheet = .threeDS(runID: detail.runID)
        }
    }

    private func configurationCard(_ detail: OrderDetailResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            PB.sectionLabel("Final selected configuration")
            configRow("Seller", "\(detail.selectedVendorName) · \(detail.selectedVendorTierLabel)")
            configRow("Payment", detail.maskedPaymentMethod)
            configRow("Delivery to", detail.shippingDestinationSummary)
            if let gtin = detail.canonicalGTIN14, !gtin.isEmpty {
                configRow("GTIN", gtin)
            }
            if let mpn = detail.normalizedBaseMPN, !mpn.isEmpty {
                configRow("Model", mpn)
            }
            if let carrier = detail.carrierName, !carrier.isEmpty {
                configRow("Carrier", carrier)
            }
            if let tracking = detail.trackingNumber, !tracking.isEmpty {
                configRow("Tracking", tracking)
            }
            if let eta = detail.estimatedDelivery, !eta.isEmpty {
                configRow("Estimated delivery", eta)
            }
            Text("Checkout: \(detail.checkoutChannel.rawValue.replacingOccurrences(of: "_", with: " "))")
                .font(.caption)
                .foregroundStyle(PB.secondary)
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func configRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(PB.secondary)
                .frame(width: 118, alignment: .leading)
            Text(value)
                .font(.subheadline.weight(.medium).monospacedDigit())
                .foregroundStyle(PB.ink)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
    }

    private func landedCostCard(_ detail: OrderDetailResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            PB.sectionLabel("Itemised landed cost")
            if let breakdown = detail.landedBreakdown {
                if breakdown.lines.isEmpty {
                    costRow("Goods", breakdown.goodsFobMinor, breakdown.currency)
                    costRow("Shipping", breakdown.shippingMinor, breakdown.currency)
                    costRow("Insurance", breakdown.insuranceMinor, breakdown.currency)
                    costRow("Customs duty", breakdown.customsDutyMinor, breakdown.currency)
                    costRow("Duty / tax", breakdown.taxMinor, breakdown.currency)
                    costRow("Border fees", breakdown.govFeesMinor, breakdown.currency)
                    costRow("Carrier fee", breakdown.carrierFeeMinor, breakdown.currency)
                } else {
                    ForEach(breakdown.lines) { line in
                        HStack(alignment: .top, spacing: 12) {
                            Text(line.label)
                                .font(.subheadline)
                                .foregroundStyle(PB.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 8)
                            Text(line.display)
                                .font(.subheadline.monospacedDigit())
                                .foregroundStyle(PB.ink)
                        }
                    }
                }
                PBDashedRule()
                HStack(spacing: 12) {
                    Text("Landed total")
                        .font(.headline)
                        .foregroundStyle(PB.ink)
                    Spacer()
                    Text(PBFormat.minor(breakdown.landedTotalEstimatedMinor, currencyCode: breakdown.currency))
                        .font(.headline.monospacedDigit())
                        .foregroundStyle(PB.ink)
                }
                Text("Price source: \(breakdown.priceSourceUsed.replacingOccurrences(of: "_", with: " ")) · \(pbTaxRegime(breakdown.taxRegimeApplied))")
                    .font(.caption)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(breakdown.warnings, id: \.self) { warning in
                    Text(warning)
                        .font(.caption)
                        .foregroundStyle(PB.caution)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else {
                Text("No breakdown is available for this order yet. The landed total above is the server's current estimate.")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func costRow(_ label: String, _ minor: Int, _ currency: String) -> some View {
        HStack(spacing: 12) {
            Text(label).font(.subheadline).foregroundStyle(PB.secondary)
            Spacer()
            Text(PBFormat.minor(minor, currencyCode: currency))
                .font(.subheadline.monospacedDigit())
                .foregroundStyle(PB.ink)
        }
    }

    private func liveWindowCard(_ detail: OrderDetailResponse) -> some View {
        let window = detail.loopholeWindow
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                PB.sectionLabel("7h 50m live tracking")
                Spacer()
                Text("#\(window.currentGeneration)")
                    .font(.caption.weight(.bold).monospacedDigit())
                    .foregroundStyle(PB.secondary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(PB.canvas, in: Capsule())
            }
            if window.isPinnedActive {
                if window.nextRenewalAt > Date() {
                    HStack(spacing: 8) {
                        Text("Renews in")
                            .font(.subheadline)
                            .foregroundStyle(PB.secondary)
                        Text(timerInterval: Date()..<window.nextRenewalAt, countsDown: true)
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(PB.ink)
                    }
                } else {
                    Text("Renewing…")
                        .font(.subheadline)
                        .foregroundStyle(PB.secondary)
                }
                Text("The Dynamic Island session renews every 7 hours 50 minutes until delivery.")
                    .font(.footnote)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Pause 7h 50m tracking") {
                    Task { await perform { try await OrchestratorClient.shared.setLiveWindow(runID: runID, enabled: false) } }
                }
                .buttonStyle(PBOutlineButtonStyle())
                .disabled(isBusy)
            } else {
                Text("Live tracking is paused. Apple Wallet tracking still updates.")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Resume 7h 50m tracking") {
                    Task { await perform { try await OrchestratorClient.shared.setLiveWindow(runID: runID, enabled: true) } }
                }
                .buttonStyle(PBOutlineButtonStyle())
                .disabled(isBusy)
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func walletCard(_ detail: OrderDetailResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            PB.sectionLabel("Apple Wallet")
            if detail.walletOrder.isEligible {
                Text("Track this order in Apple Wallet with status updates as it ships.")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if detail.walletOrder.signingConfigured {
                    Button("Add to Apple Wallet") {
                        Task { await addToWallet() }
                    }
                    .buttonStyle(PBOutlineButtonStyle())
                    .disabled(isBusy)
                } else {
                    Text("Wallet signing is not configured yet, so the pass cannot be issued.")
                        .font(.footnote)
                        .foregroundStyle(PB.caution)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let walletStatus {
                    Text(walletStatus)
                        .font(.footnote)
                        .foregroundStyle(PB.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let walletFallbackURL {
                    ShareLink(item: walletFallbackURL) {
                        Text("Share the staged .order file")
                            .font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(PB.ink)
                }
            } else {
                Text("Apple Wallet tracking becomes available once this order is purchased.")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func simulateCard(_ detail: OrderDetailResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            PB.sectionLabel("Dry-run simulation")
            Text("Drive this simulated order through its states. No merchant is contacted.")
                .font(.footnote)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 140), spacing: 8)], alignment: .leading, spacing: 8) {
                ForEach(SimulatedEvent.allCases, id: \.self) { event in
                    Button(simulateTitle(event)) {
                        Task { await perform { try await OrchestratorClient.shared.simulate(runID: runID, event: event) } }
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PB.ink)
                    .padding(.vertical, 10)
                    .frame(maxWidth: .infinity)
                    .background(PB.canvas, in: Capsule())
                    .overlay(Capsule().stroke(PB.hairline, lineWidth: 1))
                    .disabled(isBusy)
                    .pbPressFeedback()
                }
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func simulateTitle(_ event: SimulatedEvent) -> String {
        switch event {
        case .threeDS: return "Simulate 3DS"
        case .priceDrift: return "Simulate price drift"
        case .shipped: return "Mark shipped"
        case .delivered: return "Mark delivered"
        case .rotate: return "Rotate 7h50m window"
        }
    }

    private func confirmCancel(_ detail: OrderDetailResponse) -> some View {
        VStack(spacing: 12) {
            if detail.canConfirm {
                Button("Confirm buy · \(detail.priceDisplay)") {
                    Task { await perform { try await OrchestratorClient.shared.confirmOrder(runID: runID) } }
                }
                .buttonStyle(PBCapsuleButtonStyle(filled: PB.vermilion, foreground: .white))
                .disabled(isBusy)
            }
            if detail.canCancelInPressBuy {
                Button("Cancel order") { showCancelConfirm = true }
                    .buttonStyle(PBOutlineButtonStyle())
                    .disabled(isBusy)
                Text(detail.cancellationPolicyNote)
                    .font(.footnote)
                    .foregroundStyle(PB.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var legalSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(PressBuyLegalDisclosures.inlineCheckoutSummary)
                .font(.footnote)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                router.sheet = .legal
            } label: {
                Label("Purchase terms and fine print", systemImage: "doc.text")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PB.ink)
            }
            .pbPressFeedback()
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Live stream

    private func runLiveLoop() async {
        await loadInitial()
        var attempt = 0
        while !Task.isCancelled {
            do {
                for try await updated in OrchestratorClient.shared.orderEvents(runID: runID) {
                    if Task.isCancelled { break }
                    await apply(updated)
                    attempt = 0
                }
                if Task.isCancelled { break }
                await fallbackFetch()
                attempt += 1
                try? await Task.sleep(nanoseconds: UInt64(min(30, 1 + attempt * 2)) * 1_000_000_000)
            } catch {
                if Task.isCancelled { break }
                await fallbackFetch()
                attempt += 1
                try? await Task.sleep(nanoseconds: UInt64(min(30, 1 + attempt * 2)) * 1_000_000_000)
            }
        }
    }

    private func loadInitial() async {
        do {
            let fetched = try await OrchestratorClient.shared.fetchOrderDetail(runID: runID)
            await apply(fetched)
            errorMessage = nil
        } catch {
            if detail == nil { errorMessage = pbErrorMessage(error) }
        }
        isLoading = false
    }

    private func fallbackFetch() async {
        do {
            let fetched = try await OrchestratorClient.shared.fetchOrderDetail(runID: runID)
            await apply(fetched)
        } catch {
            // The reconnect loop will retry; keep showing the last known detail.
            if detail == nil { errorMessage = pbErrorMessage(error) }
        }
    }

    private func apply(_ updated: OrderDetailResponse) async {
        detail = updated
        await LiveActivityController.shared.sync(detail: updated)
    }

    // MARK: - Actions

    private func perform(_ action: () async throws -> OrderDetailResponse) async {
        guard !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        do {
            let updated = try await action()
            actionTrigger += 1
            await apply(updated)
        } catch {
            errorMessage = pbErrorMessage(error)
        }
    }

    private func selectVariation(_ axis: ProductVariationAxis, option: String) async {
        guard let current = detail, current.canModifyOrSwitchVendor, !isBusy else { return }
        var variations: [String: String] = [:]
        for existing in current.variations {
            if let selected = existing.selectedOption {
                variations[existing.id] = selected
            }
        }
        variations[axis.id] = option
        isBusy = true
        defer { isBusy = false }
        do {
            let updated = try await OrchestratorClient.shared.updateConfiguration(
                runID: runID,
                patch: ConfigurationPatch(variations: variations)
            )
            actionTrigger += 1
            await apply(updated)
        } catch {
            errorMessage = pbErrorMessage(error)
        }
    }

    private func selectSeller(_ offer: VendorPriceOffer) async {
        guard !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        do {
            let updated = try await OrchestratorClient.shared.updateConfiguration(
                runID: runID,
                patch: ConfigurationPatch(selectedOfferId: offer.id)
            )
            actionTrigger += 1
            await apply(updated)
        } catch {
            errorMessage = pbErrorMessage(error)
        }
    }

    private func addToWallet() async {
        guard !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        do {
            let archive = try await OrchestratorClient.shared.downloadWalletArchive(runID: runID)
            let outcome = try await WalletOrderSaver.saveOrStageOrderArchive(runID: runID, archiveData: archive)
            actionTrigger += 1
            switch outcome {
            case .savedViaFinanceKit:
                walletStatus = "Synced in Apple Wallet."
            case let .fallbackFileURL(url):
                walletFallbackURL = url
                walletStatus = "The signed .order file is staged — open or share it to add it to Wallet."
            }
        } catch {
            errorMessage = pbErrorMessage(error)
        }
    }
}

private extension OrderDetailResponse {
    var selectedOutVendorText: String {
        selectedVendorName.isEmpty
            ? "Seller to be confirmed"
            : "from \(selectedVendorName) · \(selectedVendorTierLabel)"
    }
}
