//
//  PressBuyStoreTests.swift
//  PressBuyTests
//
//  CaptureDebounceLock, ConsentStore and PendingDeepLinkStore behaviour.
//  Suites that share App Group defaults are serialized so parallel test
//  execution cannot race the shared keys.
//

import Foundation
import Testing

@testable import PressBuy

@MainActor
@Suite("Capture debounce lock", .serialized)
struct CaptureDebounceLockTests {
    private func makeLockFileURL() -> URL {
        FileManager.default.temporaryDirectory
            .appendingPathComponent("PressBuyTests-\(UUID().uuidString)", isDirectory: true)
            .appendingPathComponent("capture-debounce.lock")
    }

    private func lock(at epochSeconds: Double, fileURL: URL) -> CaptureDebounceLock {
        CaptureDebounceLock(
            lockFileURL: fileURL,
            now: { Date(timeIntervalSince1970: epochSeconds) }
        )
    }

    @Test("first acquire succeeds and an immediate retry inside 3 seconds fails")
    func acquireThenDebounce() {
        let fileURL = makeLockFileURL()
        defer { try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent()) }

        let t0 = 1_770_000_000.0
        #expect(lock(at: t0, fileURL: fileURL).tryAcquire(window: 3.0))
        #expect(!lock(at: t0, fileURL: fileURL).tryAcquire(window: 3.0))
        #expect(!lock(at: t0 + 2.9, fileURL: fileURL).tryAcquire(window: 3.0))
    }

    @Test("acquire succeeds again once the full 3-second window has elapsed")
    func acquireAfterWindow() {
        let fileURL = makeLockFileURL()
        defer { try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent()) }

        let t0 = 1_770_100_000.0
        #expect(lock(at: t0, fileURL: fileURL).tryAcquire(window: 3.0))
        #expect(lock(at: t0 + 3.0, fileURL: fileURL).tryAcquire(window: 3.0))
        // The successful acquire restarts the window.
        #expect(!lock(at: t0 + 3.5, fileURL: fileURL).tryAcquire(window: 3.0))
        #expect(lock(at: t0 + 6.0, fileURL: fileURL).tryAcquire(window: 3.0))
    }

    @Test("the default window is the 3-second capture debounce")
    func defaultWindowIsThreeSeconds() {
        let fileURL = makeLockFileURL()
        defer { try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent()) }

        let t0 = 1_770_200_000.0
        #expect(lock(at: t0, fileURL: fileURL).tryAcquire())
        #expect(!lock(at: t0 + 2.0, fileURL: fileURL).tryAcquire())
        #expect(lock(at: t0 + 3.0, fileURL: fileURL).tryAcquire())
        #expect(PressBuyConstants.captureDebounceSeconds == 3.0)
    }

    @Test("a zero window never debounces")
    func zeroWindow() {
        let fileURL = makeLockFileURL()
        defer { try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent()) }

        let t0 = 1_770_300_000.0
        #expect(lock(at: t0, fileURL: fileURL).tryAcquire(window: 0))
        #expect(lock(at: t0, fileURL: fileURL).tryAcquire(window: 0))
    }

    @Test("separate lock files do not debounce each other")
    func independentFiles() {
        let firstURL = makeLockFileURL()
        let secondURL = makeLockFileURL()
        defer {
            try? FileManager.default.removeItem(at: firstURL.deletingLastPathComponent())
            try? FileManager.default.removeItem(at: secondURL.deletingLastPathComponent())
        }

        let t0 = 1_770_400_000.0
        #expect(lock(at: t0, fileURL: firstURL).tryAcquire(window: 3.0))
        #expect(lock(at: t0, fileURL: secondURL).tryAcquire(window: 3.0))
    }
}

@MainActor
@Suite("Consent store", .serialized)
struct ConsentStoreTests {
    @Test("grant and revoke round trip through the store")
    func grantRevokeRoundTrip() {
        ConsentStore.setAIConsent(false)
        #expect(!ConsentStore.hasAIConsent)

        ConsentStore.setAIConsent(true)
        #expect(ConsentStore.hasAIConsent)

        ConsentStore.setAIConsent(false)
        #expect(!ConsentStore.hasAIConsent)

        ConsentStore.setAIConsent(true)
        #expect(ConsentStore.hasAIConsent)

        // Leave the shared store revoked for other suites.
        ConsentStore.setAIConsent(false)
        #expect(!ConsentStore.hasAIConsent)
    }
}

@MainActor
@Suite("Pending deep link store", .serialized)
struct PendingDeepLinkStoreTests {
    private func drain() {
        _ = PendingDeepLinkStore.take()
    }

    @Test("a stored link is returned exactly once")
    func takeOnce() {
        drain()

        let link = PressBuyDeepLink.detail(runID: "run-777")
        PendingDeepLinkStore.set(link)

        #expect(PendingDeepLinkStore.take() == link)
        #expect(PendingDeepLinkStore.take() == nil)
    }

    @Test("taking with nothing stored returns nil")
    func takeWhenEmpty() {
        drain()
        #expect(PendingDeepLinkStore.take() == nil)
    }

    @Test("the latest stored link wins and every link kind survives")
    func latestWinsAndKindsSurvive() {
        drain()

        PendingDeepLinkStore.set(.detail(runID: "run-1"))
        PendingDeepLinkStore.set(.threeDS(runID: "run-2"))
        #expect(PendingDeepLinkStore.take() == .threeDS(runID: "run-2"))
        #expect(PendingDeepLinkStore.take() == nil)

        PendingDeepLinkStore.set(.disambiguate(runID: "run-3"))
        #expect(PendingDeepLinkStore.take() == .disambiguate(runID: "run-3"))
        #expect(PendingDeepLinkStore.take() == nil)
    }
}
