import SwiftUI

/// "Customs docket" theme tokens built on PressBuyPalette.
enum PB {
    static let canvas = PressBuyPalette.canvas
    static let surface = PressBuyPalette.surface
    static let ink = PressBuyPalette.ink
    static let secondary = PressBuyPalette.secondaryInk
    static let hairline = PressBuyPalette.hairline
    static let island = PressBuyPalette.island
    static let vermilion = PressBuyPalette.vermilion
    static let saving = PressBuyPalette.saving
    static let caution = PressBuyPalette.caution

    static let cardCorner: CGFloat = 22
    static let heroTotalSize: CGFloat = 56
    static let titleSize: CGFloat = 34

    static func sectionLabel(_ text: String) -> some View {
        Text(text.uppercased())
            .font(.system(size: 11, weight: .semibold))
            .tracking(1.2)
            .foregroundStyle(secondary)
    }
}

struct PBCard: ViewModifier {
    var background: Color = PB.surface
    func body(content: Content) -> some View {
        content
            .background(background, in: RoundedRectangle(cornerRadius: PB.cardCorner, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: PB.cardCorner, style: .continuous)
                    .stroke(PB.hairline.opacity(0.7), lineWidth: 1)
            )
    }
}

extension View {
    func pbCard(_ bg: Color = PB.surface) -> some View { modifier(PBCard(background: bg)) }
    func pbPressFeedback() -> some View { buttonStyle(PBPressStyle()) }
}

struct PBPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .opacity(configuration.isPressed ? 0.85 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}

/// Solid hairline rule.
struct PBRule: View {
    var dashed = false
    var body: some View {
        Group {
            if dashed {
                PBDashedRule()
            } else {
                Rectangle().fill(PB.hairline).frame(height: 1)
            }
        }
    }
}

struct PBDashedRule: View {
    var body: some View {
        GeometryReader { geo in
            HStack(spacing: 5) {
                ForEach(0..<max(1, Int(geo.size.width / 12)), id: \.self) { _ in
                    Rectangle().fill(PB.hairline).frame(width: 7, height: 1)
                }
            }
            .frame(height: 1)
        }
        .frame(height: 1)
    }
}

struct PBCapsuleButtonStyle: ButtonStyle {
    var filled: Color = PB.vermilion
    var foreground: Color = .white
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(foreground)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 16)
            .background(filled, in: Capsule())
            .opacity(configuration.isPressed ? 0.85 : 1)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}

struct PBOutlineButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16, weight: .semibold))
            .foregroundStyle(PB.ink)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(PB.surface, in: Capsule())
            .overlay(Capsule().stroke(PB.hairline, lineWidth: 1))
            .opacity(configuration.isPressed ? 0.85 : 1)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.15), value: configuration.isPressed)
    }
}

// MARK: - Money / number formatting (minor units -> display)

enum PBFormat {
    static func minor(_ minor: Int, currencyCode: String) -> String {
        let value = Double(minor) / 100.0
        let fmt = NumberFormatter()
        fmt.numberStyle = .currency
        fmt.currencyCode = currencyCode.isEmpty ? "AUD" : currencyCode
        fmt.minimumFractionDigits = 2
        fmt.maximumFractionDigits = 2
        return fmt.string(from: NSNumber(value: value)) ?? "\(currencyCode) \(value)"
    }

    static func ppmPercent(_ ppm: Int?) -> String {
        guard let ppm else { return "No data yet" }
        let pct = Double(ppm) / 10_000.0
        return String(format: "%.0f%%", pct)
    }

    static func ppmPercentOneDecimal(_ ppm: Int?) -> String {
        guard let ppm else { return "No data yet" }
        return String(format: "%.1f%%", Double(ppm) / 10_000.0)
    }

    static func latency(_ ms: Int?) -> String {
        guard let ms else { return "No data yet" }
        if ms < 1000 { return "\(ms) ms" }
        return String(format: "%.1f s", Double(ms) / 1000.0)
    }

    static func costPer1k(_ microUsd: Int?) -> String {
        guard let microUsd else { return "No data yet" }
        // micro USD -> USD, per 1,000
        return String(format: "$%.2f", Double(microUsd) / 1_000_000.0)
    }

    /// Parse a user-entered major-unit amount ("40", "40.00", "40,00") to minor units.
    static func parseMinor(_ text: String) -> Int? {
        let cleaned = text.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespaces)
        guard !cleaned.isEmpty, let value = Double(cleaned) else { return nil }
        return Int((value * 100).rounded())
    }

    static func majorString(_ minor: Int) -> String {
        String(format: "%.2f", Double(minor) / 100.0)
    }
}

extension PurchasePhase {
    var label: String {
        switch self {
        case .scanning: return "Scanning"
        case .awaitingConfirm: return "Awaiting confirm"
        case .undoWindow: return "Auto-buy · undo window"
        case .cancelling: return "Cancelling"
        case .ordering: return "Ordering"
        case .needsAction: return "Action needed"
        case .purchased: return "Purchased"
        case .shipped: return "Shipped"
        case .delivered: return "Delivered"
        case .cancelled: return "Cancelled"
        case .failed: return "Failed"
        }
    }

    var isLive: Bool {
        switch self {
        case .scanning, .awaitingConfirm, .undoWindow, .ordering, .purchased, .shipped, .needsAction, .cancelling:
            return true
        case .delivered, .cancelled, .failed:
            return false
        }
    }
}
