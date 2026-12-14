import AppIntents

/// Siri / Shortcuts surface for the Action Button entry point.
struct PressBuyShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: BuyOnScreenItemIntent(),
            phrases: [
                "Buy on screen with \(.applicationName)",
                "Buy this on screen with \(.applicationName)",
            ],
            shortTitle: "Buy on Screen",
            systemImageName: "bag"
        )
    }
}
