import PhotosUI
import SwiftUI

/// Orders tab: live orders as solid black capsules, past orders below them,
/// pull-to-refresh, and the in-app capture entry (photo or pasted link).
struct PressBuyHomeView: View {
    @Environment(AppRouter.self) private var router

    @State private var orders: [OrderSummary] = []
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var isCapturing = false
    @State private var captureSuccessTrigger = 0

    @State private var photoItem: PhotosPickerItem?
    @State private var linkText = ""
    @State private var showConsent = false
    @State private var pendingImageData: Data?
    @State private var pendingSourceURL: URL?

    private var liveOrders: [OrderSummary] { orders.filter { $0.phase.isLive } }
    private var pastOrders: [OrderSummary] { orders.filter { !$0.phase.isLive } }

    private var pathBinding: Binding<[String]> {
        Binding(get: { router.ordersPath }, set: { router.ordersPath = $0 })
    }

    var body: some View {
        NavigationStack(path: pathBinding) {
            ZStack {
                PB.canvas.ignoresSafeArea()
                content
            }
            .navigationTitle("Orders")
            .navigationBarTitleDisplayMode(.large)
            .navigationDestination(for: String.self) { runID in
                DetailedOrderView(runID: runID)
            }
            .refreshable { await loadOrders() }
            .task { await loadOrders() }
            .pbErrorAlert($errorMessage)
            .sensoryFeedback(.success, trigger: captureSuccessTrigger)
            .onChange(of: photoItem) { _, item in
                guard let item else { return }
                Task { await loadPickedPhoto(item) }
            }
            .sheet(isPresented: $showConsent) {
                AIConsentView(onAllowed: { await retryPendingCapture() }, onDeclined: {
                    pendingImageData = nil
                    pendingSourceURL = nil
                })
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if isLoading && orders.isEmpty {
            VStack(spacing: 14) {
                ProgressView()
                Text("Loading your orders…")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    captureCard

                    if !liveOrders.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            PB.sectionLabel("Live now")
                            VStack(spacing: 10) {
                                ForEach(liveOrders) { order in
                                    NavigationLink(value: order.runID) {
                                        LiveOrderCapsule(order: order)
                                    }
                                    .buttonStyle(PBPressStyle())
                                }
                            }
                        }
                    }

                    if orders.isEmpty {
                        emptyState
                    } else if !pastOrders.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            PB.sectionLabel("Past orders")
                            VStack(spacing: 10) {
                                ForEach(pastOrders) { order in
                                    NavigationLink(value: order.runID) {
                                        PastOrderRow(order: order)
                                    }
                                    .buttonStyle(PBPressStyle())
                                }
                            }
                        }
                    }

                    if let errorMessage, !orders.isEmpty {
                        Label(errorMessage, systemImage: "exclamationmark.triangle")
                            .font(.footnote)
                            .foregroundStyle(PB.caution)
                    }
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: 12) {
            Image(systemName: "button.horizontal.top.press")
                .font(.system(size: 28))
                .foregroundStyle(PB.ink)
            Text("Nothing captured yet")
                .font(.title3.weight(.bold))
                .foregroundStyle(PB.ink)
            Text("Press the Action Button while an item is on screen and PressBuy captures it, finds sellers, and works out the true landed total. You can also share a screenshot or product link to PressBuy, or use the capture card above.")
                .font(.body)
                .foregroundStyle(PB.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var captureCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            PB.sectionLabel("Capture an item")
            Text("Screenshot it, or paste a product link.")
                .font(.headline)
                .foregroundStyle(PB.ink)

            PhotosPicker(selection: $photoItem, matching: .images, preferredItemEncoding: .automatic) {
                Label("Choose a screenshot or photo", systemImage: "photo.on.rectangle")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PB.ink)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 13)
                    .background(PB.canvas, in: Capsule())
                    .overlay(Capsule().stroke(PB.hairline, lineWidth: 1))
            }
            .disabled(isCapturing)
            .pbPressFeedback()

            HStack(spacing: 10) {
                TextField("Paste a product link", text: $linkText)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .font(.subheadline)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .background(PB.canvas, in: Capsule())
                    .overlay(Capsule().stroke(PB.hairline, lineWidth: 1))
                    .disabled(isCapturing)

                Button("Start") {
                    startLinkCapture()
                }
                .buttonStyle(PBOutlineButtonStyle())
                .frame(width: 92)
                .disabled(isCapturing || linkText.trimmingCharacters(in: .whitespaces).isEmpty)
            }

            if isCapturing {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Capturing — finding this item…")
                        .font(.footnote)
                        .foregroundStyle(PB.secondary)
                }
            } else {
                Text("The Action Button, Share Sheet and Visual Intelligence capture the same way.")
                    .font(.footnote)
                    .foregroundStyle(PB.secondary)
            }
        }
        .pbCard()
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func loadOrders() async {
        do {
            let fetched = try await OrchestratorClient.shared.fetchOrders()
            orders = fetched
            if errorMessage != nil { errorMessage = nil }
        } catch {
            if orders.isEmpty {
                errorMessage = pbErrorMessage(error)
            } else {
                errorMessage = pbErrorMessage(error)
            }
        }
        isLoading = false
    }

    private func loadPickedPhoto(_ item: PhotosPickerItem) async {
        do {
            guard let data = try await item.loadTransferable(type: Data.self) else {
                errorMessage = "That photo could not be read."
                photoItem = nil
                return
            }
            photoItem = nil
            await runCapture(imageData: data, sourceURL: nil)
        } catch {
            photoItem = nil
            errorMessage = pbErrorMessage(error)
        }
    }

    private func startLinkCapture() {
        let text = linkText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: text), url.scheme == "https", url.host != nil else {
            errorMessage = "Paste a full https product link."
            return
        }
        linkText = ""
        Task { await runCapture(imageData: nil, sourceURL: url) }
    }

    private func retryPendingCapture() async {
        let imageData = pendingImageData
        let sourceURL = pendingSourceURL
        pendingImageData = nil
        pendingSourceURL = nil
        await runCapture(imageData: imageData, sourceURL: sourceURL)
    }

    private func runCapture(imageData: Data?, sourceURL: URL?) async {
        guard !isCapturing else { return }
        isCapturing = true
        defer { isCapturing = false }
        do {
            let response = try await CaptureCoordinator.shared.capture(
                imageData: imageData,
                sourceURL: sourceURL,
                trigger: .inApp,
                shouldStripSystemChrome: false
            )
            captureSuccessTrigger += 1
            await loadOrders()
            if !router.ordersPath.contains(response.runID) {
                router.ordersPath.append(response.runID)
            }
        } catch let error as OrchestratorError {
            if case .consentRequired = error {
                pendingImageData = imageData
                pendingSourceURL = sourceURL
                showConsent = true
            } else {
                errorMessage = pbErrorMessage(error)
            }
        } catch {
            errorMessage = pbErrorMessage(error)
        }
    }
}

/// Solid black capsule for a live order, echoing the Dynamic Island.
private struct LiveOrderCapsule: View {
    let order: OrderSummary

    var body: some View {
        HStack(spacing: 12) {
            PBThumbnail(filename: order.thumbnailFilename, productImageURL: order.productImageURL, size: 48, corner: 10)
            VStack(alignment: .leading, spacing: 3) {
                Text(order.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .lineLimit(2)
                Text(order.vendorName.isEmpty ? order.statusLine : "\(order.vendorName) · \(order.statusLine)")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.75))
                    .lineLimit(2)
                if let end = countdownEnd {
                    Text(timerInterval: Date()..<end, countsDown: true)
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.white.opacity(0.9))
                }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 5) {
                Text(order.priceDisplay)
                    .font(.headline.monospacedDigit())
                    .foregroundStyle(.white)
                if order.dryRun {
                    Text("DRY RUN")
                        .font(.system(size: 10, weight: .bold))
                        .tracking(0.6)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(PB.caution, in: Capsule())
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PB.island, in: Capsule())
    }

    private var countdownEnd: Date? {
        if order.phase == .undoWindow, let seconds = order.undoDeadlineEpochSec {
            let end = Date(timeIntervalSince1970: seconds)
            if end > Date() { return end }
        }
        guard order.phase == .purchased || order.phase == .shipped, let seconds = order.chainWindowEndsAtEpochSec else { return nil }
        let end = Date(timeIntervalSince1970: seconds)
        return end > Date() ? end : nil
    }
}

private struct PastOrderRow: View {
    let order: OrderSummary

    var body: some View {
        HStack(spacing: 12) {
            PBThumbnail(filename: order.thumbnailFilename, productImageURL: order.productImageURL, size: 56)
            VStack(alignment: .leading, spacing: 3) {
                Text(order.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(PB.ink)
                    .lineLimit(2)
                Text(order.vendorName.isEmpty ? order.statusLine : "\(order.vendorName) · \(order.statusLine)")
                    .font(.caption)
                    .foregroundStyle(PB.secondary)
                    .lineLimit(2)
                if order.escalationKind != nil || order.phase == .needsAction {
                    PBActionPill(text: "Action needed")
                }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 5) {
                Text(order.priceDisplay)
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                    .foregroundStyle(PB.ink)
                PBPhaseBadge(phase: order.phase, escalationKind: order.escalationKind)
                if order.dryRun {
                    Text("DRY RUN")
                        .font(.system(size: 10, weight: .bold))
                        .tracking(0.6)
                        .foregroundStyle(PB.secondary)
                }
            }
        }
        .pbCard()
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

