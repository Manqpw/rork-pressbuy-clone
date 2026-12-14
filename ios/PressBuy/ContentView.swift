import SwiftUI

struct ContentView: View {
    @Environment(AuthManager.self) private var auth
    @Environment(AppRouter.self) private var router
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if auth.isLoading {
                loadingView
            } else if auth.user == nil {
                SignInView()
            } else {
                signedInView
            }
        }
        .preferredColorScheme(.light)
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { router.consumePendingLink() }
        }
    }

    private var loadingView: some View {
        ZStack {
            PB.canvas.ignoresSafeArea()
            VStack(spacing: 16) {
                ProgressView()
                Text("Opening PressBuy…")
                    .font(.subheadline)
                    .foregroundStyle(PB.secondary)
            }
        }
    }

    private var signedInView: some View {
        TabView(selection: tabBinding) {
            PressBuyHomeView()
                .tabItem { Label("Orders", systemImage: "bag") }
                .tag(AppTab.orders)
            BakeoffView()
                .tabItem { Label("Bake-Off", systemImage: "trophy") }
                .tag(AppTab.bakeoff)
            SetupView()
                .tabItem { Label("Setup", systemImage: "gearshape") }
                .tag(AppTab.setup)
        }
        .tint(PB.vermilion)
        .sheet(item: sheetBinding) { sheet in
            switch sheet {
            case .threeDS(let runID):
                ThreeDSAndApprovalSheet(runID: runID)
            case .disambiguate(let runID):
                MultiItemDisambiguationSheet(runID: runID)
            case .legal:
                LegalFinePrintSheet()
            }
        }
    }

    private var tabBinding: Binding<AppTab> {
        Binding(get: { router.selectedTab }, set: { router.selectedTab = $0 })
    }

    private var sheetBinding: Binding<AppSheet?> {
        Binding(get: { router.sheet }, set: { router.sheet = $0 })
    }
}
