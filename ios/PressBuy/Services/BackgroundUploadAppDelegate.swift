import Foundation
import UIKit

/// Handles completion of the background capture-upload session
/// (`com.pressbuy.app.capture.upload`, created by `OrchestratorClient`).
/// When the system relaunches the app to deliver background-session events,
/// the completion handler is stored and invoked once the session's tasks
/// have drained, so the app is not suspended mid-upload.
final class BackgroundUploadAppDelegate: NSObject, UIApplicationDelegate {
    private var pendingCompletionHandler: (() -> Void)?
    private static var current: BackgroundUploadAppDelegate?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        Self.current = self
        return true
    }

    func application(
        _ application: UIApplication,
        handleEventsForBackgroundURLSession identifier: String,
        completionHandler: @escaping () -> Void
    ) {
        guard identifier == PressBuyConstants.backgroundUploadSessionID else {
            completionHandler()
            return
        }
        pendingCompletionHandler = completionHandler
        Task { await drainBackgroundSession() }
    }

    /// Re-attaches to the shared background session and waits until its
    /// queued upload tasks finish, then fires the stored completion handler.
    private func drainBackgroundSession() async {
        let configuration = URLSessionConfiguration.background(
            withIdentifier: PressBuyConstants.backgroundUploadSessionID
        )
        configuration.sharedContainerIdentifier = PressBuyConstants.appGroupID
        configuration.sessionSendsLaunchEvents = true
        let session = URLSession(configuration: configuration)

        // Bounded wait: the system grants a limited background window, and
        // unfinished tasks survive suspension inside the daemon session.
        for _ in 0..<60 {
            let tasks = await session.getAllTasks()
            if tasks.isEmpty { break }
            try? await Task.sleep(for: .seconds(2))
        }

        let handler = pendingCompletionHandler
        pendingCompletionHandler = nil
        handler?()
    }
}
