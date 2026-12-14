import SwiftUI

/// PressBuy's "customs docket" palette. Shared by the app, the Live Activity and the Share extension.
public nonisolated enum PressBuyPalette {
    /// Bone paper canvas.
    public static let canvas = Color(red: 0xF2 / 255, green: 0xEE / 255, blue: 0xE5 / 255)
    /// Warm white card surface.
    public static let surface = Color(red: 0xFB / 255, green: 0xF9 / 255, blue: 0xF4 / 255)
    public static let ink = Color(red: 0x14 / 255, green: 0x12 / 255, blue: 0x0E / 255)
    public static let secondaryInk = Color(red: 0x7A / 255, green: 0x74 / 255, blue: 0x6A / 255)
    /// Hairlines and dashed perforation rules.
    public static let hairline = Color(red: 0xD9 / 255, green: 0xD3 / 255, blue: 0xC7 / 255)
    /// Solid black capsule for live orders, echoing the Dynamic Island.
    public static let island = Color(red: 0x0B / 255, green: 0x0B / 255, blue: 0x0C / 255)
    /// Signal vermilion: only the buy action, the selected seller and the bake-off leader.
    public static let vermilion = Color(red: 0xFF / 255, green: 0x4B / 255, blue: 0x1F / 255)
    /// Negative price deltas.
    public static let saving = Color(red: 0x1F / 255, green: 0x7A / 255, blue: 0x4D / 255)
    /// Warnings and pending verification.
    public static let caution = Color(red: 0xB7 / 255, green: 0x79 / 255, blue: 0x1F / 255)
}
