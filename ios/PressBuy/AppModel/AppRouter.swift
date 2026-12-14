import Foundation
import Observation

enum AppTab: Hashable {
    case orders
    case bakeoff
    case setup
}

enum AppSheet: Identifiable, Hashable {
    case threeDS(runID: String)
    case disambiguate(runID: String)
    case legal

    var id: String {
        switch self {
        case .threeDS(let runID): return "threeDS-\(runID)"
        case .disambiguate(let runID): return "disambiguate-\(runID)"
        case .legal: return "legal"
        }
    }
}

/// The app root's single navigation owner. Foreground navigation from
/// intents, the Share extension and Live Activity links all arrive here:
/// directly through `handle(url:)` for `pressbuy://` URLs the app opens, or
/// through `consumePendingLink()` (fed by `PendingDeepLinkStore`) when the
/// app becomes active.
@Observable
final class AppRouter {
    static let shared = AppRouter()

    var selectedTab: AppTab = .orders
    /// Run IDs pushed on the Orders NavigationStack detail screens.
    var ordersPath: [String] = []
    var sheet: AppSheet?

    private init() {}

    /// Routes a `pressbuy://runs/<runID>/<detail|three-ds|disambiguate>` URL.
    func handle(url: URL) {
        guard let link = PressBuyDeepLink(url: url) else { return }
        open(link)
    }

    func open(_ link: PressBuyDeepLink) {
        selectedTab = .orders
        let runID = link.runID
        if ordersPath.last != runID {
            ordersPath.append(runID)
        }
        switch link {
        case .detail:
            sheet = nil
        case .threeDS:
            sheet = .threeDS(runID: runID)
        case .disambiguate:
            sheet = .disambiguate(runID: runID)
        }
    }

    /// Consumes a link parked by an intent or extension while the app was in
    /// the background. Called when the scene becomes active.
    func consumePendingLink() {
        guard let link = PendingDeepLinkStore.take() else { return }
        open(link)
    }
}
