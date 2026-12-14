import SwiftUI

/// Product thumbnail: stored screenshot thumbnail first, product image URL second.
struct PBThumbnail: View {
    var filename: String?
    var productImageURL: String?
    var size: CGFloat = 56
    var corner: CGFloat = 12

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: corner, style: .continuous)
                .fill(PB.hairline.opacity(0.35))
            if let filename, let ui = ThumbnailStore.loadThumbnail(filename: filename) {
                Image(uiImage: ui)
                    .resizable()
                    .scaledToFill()
                    .frame(width: size, height: size)
                    .clipped()
            } else if let productImageURL, let url = URL(string: productImageURL) {
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .success(let image):
                        image.resizable().scaledToFill()
                    default:
                        Image(systemName: "photo").foregroundStyle(PB.secondary)
                    }
                }
                .frame(width: size, height: size)
                .clipped()
            } else {
                Image(systemName: "shippingbox").foregroundStyle(PB.secondary)
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: corner, style: .continuous))
    }
}

struct PBPhaseBadge: View {
    var phase: PurchasePhase
    var escalationKind: PurchaseEscalationKind? = nil
    var body: some View {
        let (text, bg, fg) = colors
        Text(text)
            .font(.system(size: 11, weight: .bold))
            .tracking(0.6)
            .textCase(.uppercase)
            .foregroundStyle(fg)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(bg, in: Capsule())
            .contentTransition(.numericText())
            .animation(.easeInOut(duration: 0.25), value: text)
    }

    private var colors: (String, Color, Color) {
        if phase == .needsAction {
            switch escalationKind {
            case .threeDSChallenge: return ("3DS Auth", PB.caution, .white)
            case .priceDrift: return ("Price changed", PB.caution.opacity(0.18), PB.caution)
            case .spendingLimit: return ("Spending limit", PB.caution.opacity(0.18), PB.caution)
            case .disambiguate: return ("Pick the item", PB.caution.opacity(0.18), PB.caution)
            default: return (phase.label, PB.caution.opacity(0.18), PB.caution)
            }
        }
        switch phase {
        case .purchased, .shipped, .ordering:
            return (phase.label, PB.island, .white)
        case .awaitingConfirm, .undoWindow, .scanning:
            return (phase.label, PB.caution.opacity(0.18), PB.caution)
        case .delivered:
            return (phase.label, PB.saving.opacity(0.15), PB.saving)
        case .cancelled, .failed:
            return (phase.label, PB.hairline.opacity(0.5), PB.secondary)
        default:
            return (phase.label, PB.hairline.opacity(0.5), PB.ink)
        }
    }
}

/// Amber needs-action pill used in the orders feed (matches the 3DS design row).
struct PBActionPill: View {
    var text: String
    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .bold))
            .tracking(0.5)
            .foregroundStyle(.white)
            .padding(.horizontal, 9).padding(.vertical, 4)
            .background(PB.caution, in: Capsule())
    }
}

struct PBErrorAlertModifier: ViewModifier {
    @Binding var message: String?
    func body(content: Content) -> some View {
        content.alert("Something went wrong", isPresented: Binding(
            get: { message != nil },
            set: { if !$0 { message = nil } }
        )) {
            Button("OK", role: .cancel) { message = nil }
        } message: {
            Text(message ?? "")
        }
    }
}

extension View {
    func pbErrorAlert(_ message: Binding<String?>) -> some View {
        modifier(PBErrorAlertModifier(message: message))
    }
}

func pbErrorMessage(_ error: any Error) -> String {
    if let e = error as? OrchestratorError {
        switch e {
        case .notSignedIn: return "You are signed out. Sign in and try again."
        case .consentRequired: return "AI consent is needed before a screenshot can be sent."
        case .digitalGoodsNotSupported: return "PressBuy only buys physical goods and services used outside the app."
        case .server(_, _, let m): return m.isEmpty ? "The server returned an error." : m
        case .transport(let m): return m.isEmpty ? "Network error. Check your connection." : m
        case .decoding(let m): return m.isEmpty ? "Could not read the server response." : m
        }
    }
    return (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
}
