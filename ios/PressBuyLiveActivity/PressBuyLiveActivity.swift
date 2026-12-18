import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

// PressBuy purchase Live Activity: Lock Screen banner plus Dynamic Island
// (compact / minimal / expanded) for every PurchaseContentState phase.
// Confirm and Cancel run in the extension as LiveActivityIntent buttons
// (PressBuyShared); every foreground navigation (Review, 3DS, disambiguate)
// is a Link to a PressBuyDeepLink URL, never an intent button.
//
// Dark surface only: island black #0B0B0C (PressBuyPalette.island) with
// vermilion #FF4B1F (PressBuyPalette.vermilion) reserved for Confirm Buy.

struct PressBuyLiveActivity: Widget {
    let kind: String = "PressBuyLiveActivity"

    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PurchaseActivityAttributes.self) { context in
            PurchaseLockScreenView(attributes: context.attributes, state: context.state)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    PurchaseIslandLeadingView(attributes: context.attributes, state: context.state)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    PurchaseIslandTrailingView(state: context.state)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    PurchaseIslandBottomView(attributes: context.attributes, state: context.state)
                }
            } compactLeading: {
                PurchaseCompactLeadingView(attributes: context.attributes, state: context.state)
            } compactTrailing: {
                PurchaseCompactTrailingView(state: context.state)
            } minimal: {
                PurchaseMinimalView(state: context.state)
            }
        }
        .supplementalActivityFamilies([.small])
    }
}

// MARK: - Shared presentation helpers

private enum PurchaseActivityPresentation {
    static func iconName(for state: PurchaseContentState) -> String {
        switch state.phase {
        case .scanning:
            return "magnifyingglass"
        case .undoWindow:
            return "timer"
        case .awaitingConfirm:
            return "bag"
        case .needsAction:
            switch state.escalationKind {
            case .threeDSChallenge:
                return "creditcard"
            case .disambiguate:
                return "rectangle.stack"
            case .protectedInput:
                return "lock"
            case .priceDrift, .spendingLimit, .none:
                return "exclamationmark.triangle"
            }
        case .ordering:
            return "cart"
        case .cancelling:
            return "xmark.circle"
        case .purchased:
            return "checkmark.circle"
        case .shipped:
            return "truck"
        case .delivered:
            return "checkmark.seal"
        case .cancelled:
            return "xmark.circle"
        case .failed:
            return "exclamationmark.circle"
        }
    }

    static func defaultHeadline(for state: PurchaseContentState) -> String {
        switch state.phase {
        case .scanning:
            return "Finding this item"
        case .undoWindow:
            return "Buying now — undo any time"
        case .awaitingConfirm:
            return "Confirm to buy"
        case .needsAction:
            switch state.escalationKind {
            case .threeDSChallenge:
                return "3DS verification required"
            case .priceDrift:
                return "Price changed at checkout"
            case .spendingLimit:
                return "Above your confirm limit"
            case .protectedInput:
                return "Verification needed"
            case .disambiguate:
                return "Choose which item"
            case .none:
                return "Action needed"
            }
        case .ordering:
            return "Placing your order"
        case .cancelling:
            return "Cancelling your order"
        case .purchased:
            return "Order purchased"
        case .shipped:
            return "On its way"
        case .delivered:
            return "Delivered"
        case .cancelled:
            return "Order cancelled"
        case .failed:
            return "Order could not be placed"
        }
    }

    static func headline(for state: PurchaseContentState) -> String {
        let trimmed = state.title.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? defaultHeadline(for: state) : trimmed
    }

    static func detailLine(for state: PurchaseContentState) -> String {
        let trimmed = state.subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
        switch state.phase {
        case .needsAction:
            switch state.escalationKind {
            case .threeDSChallenge:
                return "Enter verification code to complete payment"
            case .priceDrift:
                return "Approve the new total to continue"
            case .spendingLimit:
                return "Review and approve this purchase"
            case .protectedInput:
                return "Finish verification in PressBuy"
            case .disambiguate:
                return "Tap to pick the right match"
            case .none:
                return "Open PressBuy to continue"
            }
        case .undoWindow:
            return "Cancel within the undo countdown"
        case .awaitingConfirm:
            return "Nothing is charged until you confirm"
        case .purchased, .shipped:
            return "Tracking continuously"
        default:
            return ""
        }
    }

    /// Cancel stays available from every pre-terminal phase except
    /// `.cancelling`, where a cancellation is already in flight.
    static func canCancel(_ state: PurchaseContentState) -> Bool {
        !state.phase.isTerminal && state.phase != .cancelling
    }

    static func chainLabel(attributes: PurchaseActivityAttributes, state: PurchaseContentState) -> String? {
        guard state.phase.isChainEligible else { return nil }
        return "7H50M · #\(max(attributes.chainGeneration, 1))"
    }
}

private struct PurchaseThumbnailView: View {
    let filename: String
    let iconName: String
    var size: CGFloat = 38

    var body: some View {
        Group {
            if let image = ThumbnailStore.loadThumbnail(filename: filename) {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else {
                ZStack {
                    PressBuyPalette.surface.opacity(0.14)
                    Image(systemName: iconName)
                        .font(.system(size: size * 0.42, weight: .regular))
                        .foregroundStyle(.white)
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
    }
}

private struct PurchaseCountdownView: View {
    let deadline: Date
    var windowSeconds: TimeInterval = 6

    private var interval: ClosedRange<Date> {
        let end = max(deadline, Date.now)
        return max(end.addingTimeInterval(-windowSeconds), Date.now.addingTimeInterval(-windowSeconds))...end
    }

    var body: some View {
        HStack(spacing: 8) {
            Text(timerInterval: interval, countsDown: true)
                .font(.system(size: 15, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(.white)
            ProgressView(timerInterval: interval, countsDown: true)
                .tint(PressBuyPalette.vermilion)
                .frame(maxWidth: 110)
        }
    }
}

private struct PurchaseChainStatusView: View {
    let attributes: PurchaseActivityAttributes
    let state: PurchaseContentState

    var body: some View {
        Group {
            if let label = PurchaseActivityPresentation.chainLabel(attributes: attributes, state: state),
               let endsAt = state.chainWindowEndsAt {
                HStack(spacing: 6) {
                    Image(systemName: "arrow.triangle.2.circlepath")
                        .font(.system(size: 11, weight: .semibold))
                    Text(label)
                        .font(.system(size: 12, weight: .semibold))
                        .monospacedDigit()
                    Text(timerInterval: Date.now...max(endsAt, Date.now), countsDown: true)
                        .font(.system(size: 12, weight: .regular))
                        .monospacedDigit()
                        .foregroundStyle(.white.opacity(0.75))
                }
                .foregroundStyle(.white)
            }
        }
    }
}

private struct PurchaseCancelButton: View {
    let runID: String

    var body: some View {
        Button(intent: CancelOrderIntent(runID: runID)) {
            Label("Cancel", systemImage: "xmark")
                .font(.system(size: 14, weight: .semibold))
        }
        .buttonStyle(.bordered)
        .tint(.white)
        .handGestureShortcut(.primaryAction)
    }
}

private struct PurchaseConfirmButton: View {
    let runID: String

    var body: some View {
        Button(intent: ConfirmOrderIntent(runID: runID)) {
            Label("Confirm Buy", systemImage: "checkmark")
                .font(.system(size: 14, weight: .bold))
        }
        // Vermilion is reserved for the buy action.
        .buttonStyle(.borderedProminent)
        .tint(PressBuyPalette.vermilion)
    }
}

private struct PurchaseReviewLink: View {
    let url: URL
    var title: String = "Review"

    var body: some View {
        Link(destination: url) {
            Label(title, systemImage: "chevron.right")
                .font(.system(size: 14, weight: .semibold))
        }
        .buttonStyle(.bordered)
        .tint(.white)
    }
}

/// The foreground primary action for a phase that needs the user in the app:
/// 3DS entry, disambiguation, or review-and-approve for drift/limit holds.
/// Always a Link into the app by deep link, never an intent button.
private struct PurchasePrimaryLink: View {
    let attributes: PurchaseActivityAttributes
    let state: PurchaseContentState

    private var title: String {
        switch state.escalationKind {
        case .threeDSChallenge:
            return "Enter Code"
        case .disambiguate:
            return "Choose Item"
        case .priceDrift, .spendingLimit:
            return "Review & Approve"
        case .protectedInput:
            return "Verify"
        case .none:
            return "Review"
        }
    }

    var body: some View {
        Link(destination: state.resolvedPrimaryActionURL(runID: attributes.runID)) {
            Label(title, systemImage: "chevron.right")
                .font(.system(size: 14, weight: .semibold))
        }
        .buttonStyle(.bordered)
        .tint(.white)
    }
}

private struct PurchaseMicroPrintView: View {
    let state: PurchaseContentState

    var body: some View {
        let parts = [state.paymentSummary, state.shippingSummary]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        Group {
            if !parts.isEmpty {
                Text(parts.joined(separator: " · "))
                    .font(.system(size: 12))
                    .foregroundStyle(.white.opacity(0.72))
                    .lineLimit(1)
                    .privacySensitive()
            }
        }
    }
}

// MARK: - Lock Screen banner

private struct PurchaseLockScreenView: View {
    let attributes: PurchaseActivityAttributes
    let state: PurchaseContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            headerRow
            if state.phase == .undoWindow, let deadline = state.undoDeadline {
                HStack(spacing: 10) {
                    PurchaseCountdownView(deadline: deadline)
                    Spacer(minLength: 0)
                    PurchaseReviewLink(url: state.resolvedReviewOrderURL(runID: attributes.runID))
                    PurchaseCancelButton(runID: attributes.runID)
                }
            } else if state.phase == .awaitingConfirm {
                HStack(spacing: 10) {
                    PurchaseReviewLink(url: state.resolvedReviewOrderURL(runID: attributes.runID))
                    PurchaseCancelButton(runID: attributes.runID)
                    Spacer(minLength: 0)
                    PurchaseConfirmButton(runID: attributes.runID)
                }
            } else if state.phase == .needsAction {
                HStack(spacing: 10) {
                    PurchasePrimaryLink(attributes: attributes, state: state)
                    Spacer(minLength: 0)
                    if PurchaseActivityPresentation.canCancel(state) {
                        PurchaseCancelButton(runID: attributes.runID)
                    }
                }
            } else if PurchaseActivityPresentation.canCancel(state) {
                HStack(spacing: 10) {
                    Spacer(minLength: 0)
                    PurchaseCancelButton(runID: attributes.runID)
                }
            }
            PurchaseChainStatusView(attributes: attributes, state: state)
        }
        .padding(14)
        .containerBackground(PressBuyPalette.island, for: .widget)
    }

    private var headerRow: some View {
        HStack(alignment: .top, spacing: 12) {
            PurchaseThumbnailView(
                filename: attributes.thumbnailFilename,
                iconName: PurchaseActivityPresentation.iconName(for: state),
                size: 44
            )
            VStack(alignment: .leading, spacing: 3) {
                Text(PurchaseActivityPresentation.headline(for: state))
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(.white)
                    .lineLimit(2)
                let detail = PurchaseActivityPresentation.detailLine(for: state)
                if !detail.isEmpty {
                    Text(detail)
                        .font(.system(size: 13))
                        .foregroundStyle(.white.opacity(0.75))
                        .lineLimit(2)
                }
                VStack(alignment: .leading, spacing: 2) {
                    PurchasePriceLineView(state: state)
                    PurchaseMicroPrintView(state: state)
                }
            }
            Spacer(minLength: 0)
            if state.phase == .undoWindow, let deadline = state.undoDeadline {
                Text(timerInterval: Date.now...max(deadline, Date.now), countsDown: true)
                    .font(.system(size: 17, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
            } else if let price = state.priceDisplay, !price.isEmpty {
                Text(price)
                    .font(.system(size: 17, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
            }
        }
    }
}

private struct PurchasePriceLineView: View {
    let state: PurchaseContentState

    var body: some View {
        Group {
            if let size = state.sizeDisplay, !size.isEmpty {
                Text(size.uppercased())
                    .font(.system(size: 11, weight: .semibold))
                    .tracking(0.6)
                    .foregroundStyle(.white.opacity(0.72))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(Capsule().fill(PressBuyPalette.surface.opacity(0.16)))
            }
        }
    }
}

// MARK: - Dynamic Island

private struct PurchaseCompactLeadingView: View {
    let attributes: PurchaseActivityAttributes
    let state: PurchaseContentState

    var body: some View {
        PurchaseThumbnailView(
            filename: attributes.thumbnailFilename,
            iconName: PurchaseActivityPresentation.iconName(for: state),
            size: 28
        )
    }
}

private struct PurchaseCompactTrailingView: View {
    let state: PurchaseContentState

    var body: some View {
        if #available(iOS 27.0, *) {
            PurchaseCompactTrailingLimitedAwareView(state: state)
        } else {
            PurchaseCompactTrailingContentView(state: state, isLimitedInWidth: false)
        }
    }
}

@available(iOS 27.0, *)
private struct PurchaseCompactTrailingLimitedAwareView: View {
    let state: PurchaseContentState
    @Environment(\.isDynamicIslandLimitedInWidth) private var isLimitedInWidth

    var body: some View {
        PurchaseCompactTrailingContentView(state: state, isLimitedInWidth: isLimitedInWidth)
    }
}

private struct PurchaseCompactTrailingContentView: View {
    let state: PurchaseContentState
    let isLimitedInWidth: Bool

    var body: some View {
        Group {
            if isLimitedInWidth {
                // Narrow island: never return an empty trailing region.
                Image(systemName: PurchaseActivityPresentation.iconName(for: state))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.white)
            } else if state.phase == .undoWindow, let deadline = state.undoDeadline {
                Text(timerInterval: Date.now...max(deadline, Date.now), countsDown: true)
                    .font(.system(size: 14, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
            } else if let price = state.priceDisplay, !price.isEmpty {
                Text(price)
                    .font(.system(size: 14, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
            } else {
                Image(systemName: PurchaseActivityPresentation.iconName(for: state))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.white)
            }
        }
    }
}

private struct PurchaseMinimalView: View {
    let state: PurchaseContentState

    var body: some View {
        Image(systemName: PurchaseActivityPresentation.iconName(for: state))
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(state.phase == .needsAction ? PressBuyPalette.vermilion : .white)
    }
}

private struct PurchaseIslandLeadingView: View {
    let attributes: PurchaseActivityAttributes
    let state: PurchaseContentState

    var body: some View {
        HStack(spacing: 10) {
            PurchaseThumbnailView(
                filename: attributes.thumbnailFilename,
                iconName: PurchaseActivityPresentation.iconName(for: state),
                size: 38
            )
            VStack(alignment: .leading, spacing: 2) {
                Text(PurchaseActivityPresentation.headline(for: state))
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                let detail = PurchaseActivityPresentation.detailLine(for: state)
                if !detail.isEmpty {
                    Text(detail)
                        .font(.system(size: 12))
                        .foregroundStyle(.white.opacity(0.72))
                        .lineLimit(1)
                }
            }
        }
    }
}

private struct PurchaseIslandTrailingView: View {
    let state: PurchaseContentState

    var body: some View {
        VStack(alignment: .trailing, spacing: 2) {
            if state.phase == .undoWindow, let deadline = state.undoDeadline {
                Text(timerInterval: Date.now...max(deadline, Date.now), countsDown: true)
                    .font(.system(size: 17, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
                Text("UNDO")
                    .font(.system(size: 10, weight: .semibold))
                    .tracking(0.6)
                    .foregroundStyle(.white.opacity(0.72))
            } else if let price = state.priceDisplay, !price.isEmpty {
                Text(price)
                    .font(.system(size: 17, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
                if let size = state.sizeDisplay, !size.isEmpty {
                    Text(size.uppercased())
                        .font(.system(size: 10, weight: .semibold))
                        .tracking(0.6)
                        .foregroundStyle(.white.opacity(0.72))
                }
            } else {
                Image(systemName: PurchaseActivityPresentation.iconName(for: state))
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white)
            }
        }
    }
}

/// Expanded bottom region. Deliberately no `.center` region, keeping the
/// expanded island within its height budget.
private struct PurchaseIslandBottomView: View {
    let attributes: PurchaseActivityAttributes
    let state: PurchaseContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if state.phase == .undoWindow, let deadline = state.undoDeadline {
                HStack(spacing: 10) {
                    PurchaseCountdownView(deadline: deadline)
                    Spacer(minLength: 0)
                    PurchaseReviewLink(url: state.resolvedReviewOrderURL(runID: attributes.runID))
                    PurchaseCancelButton(runID: attributes.runID)
                }
            } else if state.phase == .awaitingConfirm {
                PurchaseMicroPrintView(state: state)
                HStack(spacing: 10) {
                    PurchaseReviewLink(url: state.resolvedReviewOrderURL(runID: attributes.runID))
                    PurchaseCancelButton(runID: attributes.runID)
                    Spacer(minLength: 0)
                    PurchaseConfirmButton(runID: attributes.runID)
                }
            } else if state.phase == .needsAction {
                HStack(spacing: 10) {
                    PurchasePrimaryLink(attributes: attributes, state: state)
                    Spacer(minLength: 0)
                    if PurchaseActivityPresentation.canCancel(state) {
                        PurchaseCancelButton(runID: attributes.runID)
                    }
                }
            } else if PurchaseActivityPresentation.canCancel(state) {
                HStack(spacing: 10) {
                    PurchaseMicroPrintView(state: state)
                    Spacer(minLength: 0)
                    PurchaseCancelButton(runID: attributes.runID)
                }
            } else {
                PurchaseMicroPrintView(state: state)
            }
            PurchaseChainStatusView(attributes: attributes, state: state)
        }
    }
}
