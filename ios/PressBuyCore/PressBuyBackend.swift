import Foundation

/// Single module that picks dev vs production orchestrator and pay-site addresses.
/// `#if DEBUG` is the dev/preview backend; release builds use the production hosts.
public nonisolated enum PressBuyBackend {
    public static var baseURL: URL {
        #if DEBUG
        return URL(string: "https://1wt54nvmaw3yekepo2753-backend.rork.live")!
        #else
        return URL(string: "https://pressbuy-clone.rork.app")!
        #endif
    }

    public static var payWebURL: URL {
        #if DEBUG
        return URL(string: "https://1wt54nvmaw3yekepo2753-web.rork.live")!
        #else
        return URL(string: "https://pressbuy-clone-8c74f5.rork.app")!
        #endif
    }
}
