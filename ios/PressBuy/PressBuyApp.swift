import SwiftUI

@main
struct PressBuyApp: App {
    @UIApplicationDelegateAdaptor(BackgroundUploadAppDelegate.self) private var appDelegate
    @State private var authManager = AuthManager()
    @Environment(\.scenePhase) private var scenePhase

    init() {
        LiveActivityTokenSync.start()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environment(authManager)
                .environment(AppRouter.shared)
                .onOpenURL { url in
                    AppRouter.shared.handle(url: url)
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active {
                        AppRouter.shared.consumePendingLink()
                    }
                }
        }
    }
}
