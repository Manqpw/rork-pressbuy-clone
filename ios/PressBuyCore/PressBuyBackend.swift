import Foundation

/// Single module that picks dev vs production orchestrator and pay-site addresses.
/// `#if DEBUG` is the dev/preview backend; release builds use the production hosts.
public nonisolated enum PressBuyBackend {
    public static var baseURL: URL {
        if let override = localOverride(key: "PRESSBUY_LOCAL_API_URL") {
            return override
        }
        #if DEBUG
        // Share Extension and Debug builds talk to the local API from `bun run dev`.
        return URL(string: "http://127.0.0.1:43188")!
        #else
        return URL(string: "https://pressbuy-clone.rork.app")!
        #endif
    }

    public static var payWebURL: URL {
        if let override = localOverride(key: "PRESSBUY_LOCAL_PAY_URL") {
            return override
        }
        #if DEBUG
        return URL(string: "http://127.0.0.1:43187")!
        #else
        return URL(string: "https://pressbuy-clone-8c74f5.rork.app")!
        #endif
    }

    private static func localOverride(key: String) -> URL? {
        guard let raw = ProcessInfo.processInfo.environment[key], let url = URL(string: raw), url.scheme == "http" || url.scheme == "https" else {
            return nil
        }
        return url
    }
}
