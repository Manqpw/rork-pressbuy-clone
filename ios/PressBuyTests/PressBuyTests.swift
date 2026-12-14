//
//  PressBuyTests.swift
//  PressBuyTests
//
//  Core contract tests: deep links, sealed-URL validation, content-state
//  Codable round trip and the APNs payload byte budget.
//

import Foundation
import Testing

@testable import PressBuy

@MainActor
@Suite("Deep links")
struct PressBuyDeepLinkTests {
    @Test("detail link round trips through its URL")
    func detailRoundTrip() {
        let link = PressBuyDeepLink.detail(runID: "run-123_AB")
        #expect(link.url.absoluteString == "pressbuy://runs/run-123_AB/detail")
        #expect(PressBuyDeepLink(url: link.url) == link)
        #expect(link.runID == "run-123_AB")
    }

    @Test("three-DS and disambiguate links round trip through their URLs")
    func actionLinksRoundTrip() {
        let threeDS = PressBuyDeepLink.threeDS(runID: "run-9")
        #expect(threeDS.url.absoluteString == "pressbuy://runs/run-9/three-ds")
        #expect(PressBuyDeepLink(url: threeDS.url) == threeDS)

        let disambiguate = PressBuyDeepLink.disambiguate(runID: "run-9")
        #expect(disambiguate.url.absoluteString == "pressbuy://runs/run-9/disambiguate")
        #expect(PressBuyDeepLink(url: disambiguate.url) == disambiguate)
    }

    @Test("foreign and malformed URLs are not deep links")
    func rejectsMalformed() {
        let rejected = [
            "https://example.com/runs/run-1/detail",
            "pressbuy://runs/run-1/unknown",
            "pressbuy://runs/run-1",
            "pressbuy://runs/run-1/detail/extra",
            "pressbuy://runs//detail",
            "pressbuy://orders/run-1/detail",
            "pressbuy://runs/run%201/detail",
            "pressbuy://runs/run.1/detail",
            "pressbuy://runs/\(String(repeating: "a", count: 81))/detail",
        ]
        for raw in rejected {
            #expect(PressBuyDeepLink(url: URL(string: raw)!) == nil, "should reject \(raw)")
        }
        #expect(PressBuyDeepLink(url: URL(string: "pressbuy://runs/\(String(repeating: "a", count: 80))/detail")!) != nil)
    }

    @Test("content state resolves its review and primary-action URLs")
    func resolvedURLs() {
        let runID = "run-42"
        let base = PurchaseContentState(phase: .awaitingConfirm, title: "t", subtitle: "s")
        #expect(base.resolvedReviewOrderURL(runID: runID) == PressBuyDeepLink.detail(runID: runID).url)
        #expect(base.resolvedPrimaryActionURL(runID: runID) == PressBuyDeepLink.detail(runID: runID).url)

        var threeDS = base
        threeDS.escalationKind = .threeDSChallenge
        #expect(threeDS.resolvedPrimaryActionURL(runID: runID) == PressBuyDeepLink.threeDS(runID: runID).url)

        var disambiguate = base
        disambiguate.escalationKind = .disambiguate
        #expect(disambiguate.resolvedPrimaryActionURL(runID: runID) == PressBuyDeepLink.disambiguate(runID: runID).url)

        for kind in [PurchaseEscalationKind.priceDrift, .spendingLimit, .protectedInput] {
            var state = base
            state.escalationKind = kind
            #expect(state.resolvedPrimaryActionURL(runID: runID) == PressBuyDeepLink.detail(runID: runID).url)
        }
    }
}

@MainActor
@Suite("Sealed URL validation")
struct SealedURLValidatorTests {
    @Test("allowlisted hosts pass strict validation")
    func allowsExactAndCrossmintHosts() {
        let allowed = [
            "https://crossmint.com/checkout/session/abc",
            "https://www.crossmint.com/api/unstable/agent-checkouts",
            "https://pay.crossmint.com/session/abc",
            "https://1wt54nvmaw3yekepo2753-backend.rork.live/v1/runs",
            "https://pressbuy-clone.rork.app/pay",
            "https://api.pressbuy.app/v1/profile",
            "https://pay.pressbuy.app/checkout",
        ]
        for raw in allowed {
            #expect(SealedURLValidator.validate(raw) != nil, "should allow \(raw)")
        }
    }

    @Test("lookalike, insecure and credentialed URLs fail strict validation")
    func deniesStrict() {
        let denied = [
            "http://crossmint.com/checkout",
            "https://evilcrossmint.com/checkout",
            "https://crossmint.com.evil.example/checkout",
            "https://not-crossmint.com/checkout",
            "https://merchant.example/product",
            "https://user:password@crossmint.com/checkout",
            "https://user@crossmint.com/checkout",
            "https://127.0.0.1/checkout",
            "https://[::1]/checkout",
            "https://crossmint.com:8443/checkout",
            "ftp://crossmint.com/checkout",
            "not a url",
            "",
        ]
        for raw in denied {
            #expect(SealedURLValidator.validate(raw) == nil, "should deny \(raw)")
        }
    }

    @Test("approval URLs accept any https host but keep the transport guards")
    func approvalURLRules() {
        #expect(SealedURLValidator.validateApprovalURL("https://3ds.bank.example/verify?token=abc") != nil)
        #expect(SealedURLValidator.validateApprovalURL("https://acs.visa.example:443/challenge") != nil)

        let denied = [
            "http://3ds.bank.example/verify",
            "https://user:password@3ds.bank.example/verify",
            "https://192.168.0.1/verify",
            "https://3ds.bank.example:8443/verify",
            "pressbuy://runs/run-1/three-ds",
        ]
        for raw in denied {
            #expect(SealedURLValidator.validateApprovalURL(raw) == nil, "should deny \(raw)")
        }
    }
}

@MainActor
@Suite("Content state Codable")
struct PurchaseContentStateCodableTests {
    /// Inlined fixture (never read from disk): dates travel as Unix epoch
    /// seconds, escalation kinds use their wire raw values.
    private let fixtureJSON = """
    {
      "phase": "needsAction",
      "title": "Sony headphones",
      "subtitle": "3DS verification required",
      "priceDisplay": "A$253.00",
      "sizeDisplay": "Size M",
      "paymentSummary": "Visa ••4242",
      "shippingSummary": "AusPost Locker · 3207",
      "undoDeadline": 1770000006.5,
      "chainWindowEndsAt": 1770028200,
      "escalationKind": "three_ds",
      "approvalURL": "https://3ds.bank.example/verify?token=abc"
    }
    """

    @Test("fixture decodes every field")
    func decodesFixture() throws {
        let state = try JSONDecoder().decode(PurchaseContentState.self, from: Data(fixtureJSON.utf8))
        #expect(state.phase == .needsAction)
        #expect(state.title == "Sony headphones")
        #expect(state.subtitle == "3DS verification required")
        #expect(state.priceDisplay == "A$253.00")
        #expect(state.sizeDisplay == "Size M")
        #expect(state.paymentSummary == "Visa ••4242")
        #expect(state.shippingSummary == "AusPost Locker · 3207")
        #expect(state.undoDeadline == Date(timeIntervalSince1970: 1_770_000_006.5))
        #expect(state.chainWindowEndsAt == Date(timeIntervalSince1970: 1_770_028_200))
        #expect(state.escalationKind == .threeDSChallenge)
        #expect(state.approvalURL == "https://3ds.bank.example/verify?token=abc")
    }

    @Test("encoded state decodes back to an equal value")
    func roundTrip() throws {
        let original = try JSONDecoder().decode(PurchaseContentState.self, from: Data(fixtureJSON.utf8))
        let encoded = try JSONEncoder().encode(original)
        let decoded = try JSONDecoder().decode(PurchaseContentState.self, from: encoded)
        #expect(decoded == original)

        // Re-encoding the decoded value is stable (epoch-second dates).
        #expect(try JSONEncoder().encode(decoded) == encoded)
    }

    @Test("minimal fixture decodes with nil optionals")
    func decodesMinimal() throws {
        let json = #"{"phase":"scanning","title":"Looking","subtitle":"Finding matches"}"#
        let state = try JSONDecoder().decode(PurchaseContentState.self, from: Data(json.utf8))
        #expect(state.phase == .scanning)
        #expect(state.priceDisplay == nil)
        #expect(state.sizeDisplay == nil)
        #expect(state.paymentSummary == nil)
        #expect(state.shippingSummary == nil)
        #expect(state.undoDeadline == nil)
        #expect(state.chainWindowEndsAt == nil)
        #expect(state.escalationKind == nil)
        #expect(state.approvalURL == nil)
    }

    @Test("every phase and escalation kind survives a round trip")
    func allCasesRoundTrip() throws {
        for phase in PurchasePhase.allCases {
            let state = PurchaseContentState(
                phase: phase,
                title: "Item",
                subtitle: "Status",
                priceDisplay: "A$10.00",
                undoDeadline: Date(timeIntervalSince1970: 1_770_000_000),
                chainWindowEndsAt: Date(timeIntervalSince1970: 1_770_028_200)
            )
            let decoded = try JSONDecoder().decode(
                PurchaseContentState.self,
                from: JSONEncoder().encode(state)
            )
            #expect(decoded == state)
        }

        let kinds: [PurchaseEscalationKind] = [.threeDSChallenge, .spendingLimit, .priceDrift, .protectedInput, .disambiguate]
        for kind in kinds {
            var state = PurchaseContentState(phase: .needsAction, title: "Item", subtitle: "Status")
            state.escalationKind = kind
            let decoded = try JSONDecoder().decode(
                PurchaseContentState.self,
                from: JSONEncoder().encode(state)
            )
            #expect(decoded == state)
            #expect(decoded.escalationKind == kind)
        }
    }
}

@MainActor
@Suite("APNs payload budget")
struct APNsByteBudgetTests {
    private func encodedSize(_ state: PurchaseContentState) throws -> Int {
        try JSONEncoder().encode(state).count
    }

    @Test("a fully populated content state encodes under 3,800 bytes")
    func populatedStateFits() throws {
        let state = PurchaseContentState(
            phase: .awaitingConfirm,
            title: "Sony WH-1000XM5 wireless noise-cancelling headphones in black",
            subtitle: "JB Hi-Fi · ships to AusPost Locker · 3207",
            priceDisplay: "A$253.00 landed",
            sizeDisplay: "One size",
            paymentSummary: "Visa ••4242 · zero-FX order intent",
            shippingSummary: "AusPost Locker · 3207 · A$45.00 estimated courier disbursement",
            undoDeadline: Date(timeIntervalSince1970: 1_770_000_006),
            chainWindowEndsAt: Date(timeIntervalSince1970: 1_770_028_200),
            escalationKind: .priceDrift,
            approvalURL: "https://3ds.bank.example/verify?token=0123456789abcdef0123456789abcdef"
        )
        #expect(try encodedSize(state) < 3_800)
        #expect(PressBuyConstants.apnsMaxPayloadBytes == 3_800)
    }

    @Test("clamping pulls an oversized state back under the budget")
    func clampedStateFits() throws {
        let bloated = PurchaseContentState(
            phase: .needsAction,
            title: String(repeating: "Long product title ", count: 160),
            subtitle: String(repeating: "Verbose status line ", count: 220),
            priceDisplay: "A$253.00",
            sizeDisplay: "Size M",
            paymentSummary: String(repeating: "payment ", count: 120),
            shippingSummary: String(repeating: "shipping ", count: 120),
            chainWindowEndsAt: Date(timeIntervalSince1970: 1_770_028_200),
            escalationKind: .threeDSChallenge,
            approvalURL: "https://3ds.bank.example/verify?token=" + String(repeating: "ab", count: 400)
        )
        #expect(try encodedSize(bloated) >= 3_800)

        let clamped = bloated.clampedToAPNsByteBudget()
        #expect(try encodedSize(clamped) < 3_800)
        #expect(clamped.phase == .needsAction)
        #expect(clamped.escalationKind == .threeDSChallenge)
        #expect(clamped.priceDisplay == "A$253.00")
    }
}
