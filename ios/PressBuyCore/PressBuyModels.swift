import ActivityKit
import CoreGraphics
import Foundation

// Swift mirror of backend/src/types/contracts.ts. Field names match the JSON exactly (camelCase).
// Every type here is nonisolated + Sendable: this file is compiled into the app, the Live Activity
// extension and the Share extension.

// MARK: - Constants

public nonisolated enum PressBuyConstants {
    public static let appName = "PressBuy"
    public static let appGroupID = "group.com.pressbuy.app.shared"
    public static let keychainGroupSuffix = "com.pressbuy.app.shared"
    public static let urlScheme = "pressbuy"
    public static let backgroundUploadSessionID = "com.pressbuy.app.capture.upload"
    public static let walletOrderTypeID = "order.com.pressbuy.purchase"
    /// 7h 50m: the Live Activity renewal period.
    public static let chainWindowSeconds: TimeInterval = 28_200
    public static let chainWindowMilliseconds: Int = 28_200_000
    public static let apnsMaxPayloadBytes = 3_800
    public static let captureDebounceSeconds: TimeInterval = 3.0
    public static let thumbnailRetentionSeconds: TimeInterval = 604_800
}

// MARK: - Live Activity attributes

public nonisolated struct PurchaseActivityAttributes: ActivityAttributes, Sendable {
    public nonisolated struct ContentState: Codable, Hashable, Sendable {
        public nonisolated enum Phase: String, Codable, Hashable, CaseIterable, Sendable {
            case scanning, awaitingConfirm, undoWindow, cancelling, ordering
            case needsAction, purchased, shipped, delivered, cancelled, failed

            /// True once nothing further can happen to the run.
            public var isTerminal: Bool {
                self == .delivered || self == .cancelled || self == .failed
            }

            /// True while the 7h 50m chain should keep the activity alive.
            public var isChainEligible: Bool {
                self == .purchased || self == .shipped
            }
        }

        public nonisolated enum EscalationKind: String, Codable, Hashable, Sendable {
            case threeDSChallenge = "three_ds"
            case spendingLimit = "spending_limit"
            case priceDrift = "price_drift"
            case protectedInput = "protected_input"
            case disambiguate = "disambiguate"
        }

        public var phase: Phase
        public var title: String
        public var subtitle: String
        public var priceDisplay: String?
        public var sizeDisplay: String?
        public var paymentSummary: String?
        public var shippingSummary: String?
        public var undoDeadline: Date?
        public var chainWindowEndsAt: Date?
        public var escalationKind: EscalationKind?
        public var approvalURL: String?

        public init(
            phase: Phase,
            title: String,
            subtitle: String,
            priceDisplay: String? = nil,
            sizeDisplay: String? = nil,
            paymentSummary: String? = nil,
            shippingSummary: String? = nil,
            undoDeadline: Date? = nil,
            chainWindowEndsAt: Date? = nil,
            escalationKind: EscalationKind? = nil,
            approvalURL: String? = nil
        ) {
            self.phase = phase
            self.title = title
            self.subtitle = subtitle
            self.priceDisplay = priceDisplay
            self.sizeDisplay = sizeDisplay
            self.paymentSummary = paymentSummary
            self.shippingSummary = shippingSummary
            self.undoDeadline = undoDeadline
            self.chainWindowEndsAt = chainWindowEndsAt
            self.escalationKind = escalationKind
            self.approvalURL = approvalURL
        }

        private enum CodingKeys: String, CodingKey {
            case phase, title, subtitle, priceDisplay, sizeDisplay
            case paymentSummary, shippingSummary, undoDeadline
            case chainWindowEndsAt, escalationKind, approvalURL
        }

        // Dates travel as Unix epoch seconds so APNs payloads decode without a date strategy.
        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            phase = try c.decode(Phase.self, forKey: .phase)
            title = try c.decode(String.self, forKey: .title)
            subtitle = try c.decode(String.self, forKey: .subtitle)
            priceDisplay = try c.decodeIfPresent(String.self, forKey: .priceDisplay)
            sizeDisplay = try c.decodeIfPresent(String.self, forKey: .sizeDisplay)
            paymentSummary = try c.decodeIfPresent(String.self, forKey: .paymentSummary)
            shippingSummary = try c.decodeIfPresent(String.self, forKey: .shippingSummary)
            if let undoSec = try c.decodeIfPresent(Double.self, forKey: .undoDeadline) {
                undoDeadline = Date(timeIntervalSince1970: undoSec)
            } else {
                undoDeadline = nil
            }
            if let chainSec = try c.decodeIfPresent(Double.self, forKey: .chainWindowEndsAt) {
                chainWindowEndsAt = Date(timeIntervalSince1970: chainSec)
            } else {
                chainWindowEndsAt = nil
            }
            escalationKind = try c.decodeIfPresent(EscalationKind.self, forKey: .escalationKind)
            approvalURL = try c.decodeIfPresent(String.self, forKey: .approvalURL)
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(phase, forKey: .phase)
            try c.encode(title, forKey: .title)
            try c.encode(subtitle, forKey: .subtitle)
            try c.encodeIfPresent(priceDisplay, forKey: .priceDisplay)
            try c.encodeIfPresent(sizeDisplay, forKey: .sizeDisplay)
            try c.encodeIfPresent(paymentSummary, forKey: .paymentSummary)
            try c.encodeIfPresent(shippingSummary, forKey: .shippingSummary)
            try c.encodeIfPresent(undoDeadline?.timeIntervalSince1970, forKey: .undoDeadline)
            try c.encodeIfPresent(chainWindowEndsAt?.timeIntervalSince1970, forKey: .chainWindowEndsAt)
            try c.encodeIfPresent(escalationKind, forKey: .escalationKind)
            try c.encodeIfPresent(approvalURL, forKey: .approvalURL)
        }

        public func resolvedReviewOrderURL(runID: String) -> URL {
            PressBuyDeepLink.detail(runID: runID).url
        }

        public func resolvedPrimaryActionURL(runID: String) -> URL {
            switch escalationKind {
            case .threeDSChallenge:
                return PressBuyDeepLink.threeDS(runID: runID).url
            case .disambiguate:
                return PressBuyDeepLink.disambiguate(runID: runID).url
            case .spendingLimit, .priceDrift, .protectedInput, .none:
                return PressBuyDeepLink.detail(runID: runID).url
            }
        }

        /// Shortens free text until the JSON encoding fits the APNs budget.
        public func clampedToAPNsByteBudget(maxBytes: Int = PressBuyConstants.apnsMaxPayloadBytes) -> Self {
            var copy = self
            let encoder = JSONEncoder()
            func size(_ state: Self) -> Int { (try? encoder.encode(state).count) ?? 0 }
            while size(copy) > maxBytes, copy.subtitle.count > 16 {
                copy.subtitle = String(copy.subtitle.dropLast(6)) + "…"
            }
            while size(copy) > maxBytes, copy.title.count > 16 {
                copy.title = String(copy.title.dropLast(6)) + "…"
            }
            if size(copy) > maxBytes { copy.approvalURL = nil }
            if size(copy) > maxBytes { copy.shippingSummary = nil }
            if size(copy) > maxBytes { copy.paymentSummary = nil }
            return copy
        }
    }

    public let runID: String
    public let chainGeneration: Int
    public let thumbnailFilename: String

    public init(runID: String, chainGeneration: Int = 1, thumbnailFilename: String) {
        self.runID = runID
        self.chainGeneration = chainGeneration
        self.thumbnailFilename = thumbnailFilename
    }
}

public typealias PurchasePhase = PurchaseActivityAttributes.ContentState.Phase
public typealias PurchaseEscalationKind = PurchaseActivityAttributes.ContentState.EscalationKind
public typealias PurchaseContentState = PurchaseActivityAttributes.ContentState

// MARK: - Deep links

public nonisolated enum PressBuyDeepLink: Hashable, Sendable {
    case detail(runID: String)
    case threeDS(runID: String)
    case disambiguate(runID: String)

    public var runID: String {
        switch self {
        case .detail(let id), .threeDS(let id), .disambiguate(let id): return id
        }
    }

    public var url: URL {
        let suffix: String
        switch self {
        case .detail: suffix = "detail"
        case .threeDS: suffix = "three-ds"
        case .disambiguate: suffix = "disambiguate"
        }
        var components = URLComponents()
        components.scheme = PressBuyConstants.urlScheme
        components.host = "runs"
        components.path = "/\(runID)/\(suffix)"
        return components.url ?? URL(fileURLWithPath: "/")
    }

    /// Parses pressbuy://runs/<runID>/<detail|three-ds|disambiguate>. Anything else is nil.
    public init?(url: URL) {
        guard url.scheme?.lowercased() == PressBuyConstants.urlScheme, url.host == "runs" else { return nil }
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.count == 2 else { return nil }
        let runID = parts[0]
        guard !runID.isEmpty,
              runID.count <= 80,
              runID.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" })
        else { return nil }
        switch parts[1] {
        case "detail": self = .detail(runID: runID)
        case "three-ds": self = .threeDS(runID: runID)
        case "disambiguate": self = .disambiguate(runID: runID)
        default: return nil
        }
    }
}

// MARK: - Shared enumerations

public nonisolated enum TriggerSource: String, Codable, Hashable, Sendable {
    case actionButton = "action_button"
    case shareSheet = "share_sheet"
    case visualIntelligence = "visual_intelligence"
    case inApp = "in_app"
    case bakeoffReplay = "bakeoff_replay"
}

public nonisolated enum GoodsClassification: String, Codable, Hashable, Sendable {
    case physicalOrOutOfAppService = "physical_or_out_of_app_service"
    case digitalInAppContent = "digital_in_app_content"
}

public nonisolated enum CheckoutChannel: String, Codable, Hashable, Sendable {
    case ucp, crossmint, rye
    case evervaultPassthrough = "evervault_passthrough"
    case dryRun = "dry_run"
}

public nonisolated enum OfferBucket: String, Codable, Hashable, CaseIterable, Sendable {
    case domesticAuthorized = "domestic_authorized"
    case domestic3P = "domestic_3p"
    case crossBorder = "cross_border"
    case quarantined = "quarantined"
}

// MARK: - Landed cost

public nonisolated struct LandedCostLine: Codable, Hashable, Identifiable, Sendable {
    public let key: String
    public let label: String
    public let amountMinor: Int
    public let display: String
    public let includedInSticker: Bool
    public var id: String { key }
}

public nonisolated struct LandedCostBreakdown: Codable, Hashable, Sendable {
    public let currency: String
    public let priceSourceUsed: String
    public let goodsFobMinor: Int
    public let shippingMinor: Int
    public let insuranceMinor: Int
    public let customsDutyMinor: Int
    public let taxMinor: Int
    public let taxIncludedInStickerMinor: Int
    public let govFeesMinor: Int
    public let carrierFeeMinor: Int
    public let landedTotalBeforeCarrierFeeMinor: Int
    public let landedTotalEstimatedMinor: Int
    public let unitLandedCostMinor: Int
    public let packCount: Int
    public let taxRegimeApplied: String
    public let warnings: [String]
    public let lines: [LandedCostLine]
}

public nonisolated struct VendorPriceOffer: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let vendorName: String
    public let vendorDomain: String
    public let canonicalCheckoutUrl: String
    public let affiliateOutboundUrl: String?
    public let originCountry: String
    public let bucket: OfferBucket
    public let sellerTier: String
    public let priceSourceUsed: String
    public let itemPriceDisplay: String
    public let shippingDisplay: String
    public let taxAndDutyDisplay: String
    public let landedTotalDisplay: String
    public let landedTotalMinor: Int
    public let deltaBadge: String
    public let taxRegimeApplied: String
    public let warnings: [String]
    public let quarantineReasons: [String]
    public let estimatedDelivery: String
    public let inStock: Bool
    public let isSelected: Bool
    public let providerId: String
    public let breakdownLines: [LandedCostLine]
}

// MARK: - Order DTOs

public nonisolated struct ProductVariationAxis: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let label: String
    public let options: [String]
    public let selectedOption: String?
}

public nonisolated struct OrderTimelineEvent: Codable, Hashable, Identifiable, Sendable {
    public nonisolated enum State: String, Codable, Hashable, Sendable {
        case completed, current, upcoming, warning, cancelled
    }
    public let id: String
    public let title: String
    public let detail: String
    public let timestampISO8601: String?
    public let state: State
}

public nonisolated struct LoopholeWindowStatus: Codable, Hashable, Sendable {
    public let isPinnedActive: Bool
    public let currentGeneration: Int
    public let cycleDurationSeconds: Int
    public let currentCycleStartedAtEpochSec: Double
    public let nextRenewalAtEpochSec: Double

    public var nextRenewalAt: Date { Date(timeIntervalSince1970: nextRenewalAtEpochSec) }
}

public nonisolated struct WalletOrderMeta: Codable, Hashable, Sendable {
    public let isEligible: Bool
    public let orderTypeIdentifier: String
    public let orderIdentifier: String
    public let lastUpdatedEpochSec: Double?
    public let signingConfigured: Bool
}

public nonisolated struct ActionBanner: Codable, Hashable, Sendable {
    public let kind: PurchaseEscalationKind
    public let title: String
    public let body: String
    public let ctaLabel: String
    public let ctaURL: String
}

public nonisolated struct DisambiguationCandidate: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let index: Int
    public let title: String
    public let fromPriceDisplay: String?
    public let x: Double
    public let y: Double
    public let width: Double
    public let height: Double
    public let goodsClassification: GoodsClassification

    /// Normalised 0...1 rect, origin top-left.
    public var normalizedRect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
}

public nonisolated struct OrderSummary: Codable, Hashable, Identifiable, Sendable {
    public let runID: String
    public let phase: PurchasePhase
    public let title: String
    public let vendorName: String
    public let priceDisplay: String
    public let statusLine: String
    public let thumbnailFilename: String
    public let productImageURL: String?
    public let escalationKind: PurchaseEscalationKind?
    public let createdAtEpochSec: Double
    public let livePinningEnabled: Bool
    public let chainGeneration: Int
    public let chainWindowEndsAtEpochSec: Double?
    public let undoDeadlineEpochSec: Double?
    public let dryRun: Bool
    public var id: String { runID }
}

public nonisolated struct OrderListResponse: Codable, Hashable, Sendable {
    public let orders: [OrderSummary]
}

public nonisolated struct OrderDetailResponse: Codable, Hashable, Sendable {
    public let runID: String
    public let phase: PurchasePhase
    public let contentState: PurchaseContentState
    public let productTitle: String
    public let brandName: String
    public let canonicalGTIN14: String?
    public let normalizedBaseMPN: String?
    public let thumbnailFilename: String
    public let productImageURL: String?
    public let selectedVendorName: String
    public let selectedVendorTierLabel: String
    public let priceDisplay: String
    public let landedTotalMinor: Int
    public let currencyCode: String
    public let landedBreakdown: LandedCostBreakdown?
    public let maskedPaymentMethod: String
    public let shippingDestinationSummary: String
    public let orderConfirmationNumber: String?
    public let carrierName: String?
    public let trackingNumber: String?
    public let estimatedDelivery: String?
    public let canModifyOrSwitchVendor: Bool
    public let canConfirm: Bool
    public let canCancelInPressBuy: Bool
    public let cancellationPolicyNote: String
    public let actionBanner: ActionBanner?
    public let candidates: [DisambiguationCandidate]
    public let screenshotAspectRatio: Double?
    public let variations: [ProductVariationAxis]
    public let vendorComparisons: [VendorPriceOffer]
    public let timeline: [OrderTimelineEvent]
    public let loopholeWindow: LoopholeWindowStatus
    public let walletOrder: WalletOrderMeta
    public let checkoutChannel: CheckoutChannel
    public let dryRun: Bool
    public let sealedSessionURL: String?

    public func offers(in bucket: OfferBucket) -> [VendorPriceOffer] {
        vendorComparisons.filter { $0.bucket == bucket }
    }
}

// MARK: - Profile

public nonisolated struct ShoppingProfile: Codable, Hashable, Sendable {
    public var userId: String
    public var countryCode: String
    public var currencyCode: String
    public var postalCode: String
    public var autoBuyUndoMaxMinor: Int
    public var instantConfirmMaxMinor: Int
    public var undoWindowSeconds: Int
    public var includeClubPricing: Bool
    public var cardFxSpreadPpm: Int
    public var maskedPaymentSummary: String
    public var shippingSummary: String
    public var defaultSizes: [String: String]
    public var hasBuyerProfile: Bool
    public var hasFallbackStreetProfile: Bool
    public var hasBrowserProfile: Bool
    public var hasOrderIntent: Bool
    public var hasZeroFxOrderIntent: Bool
    public var aiConsentAtEpochSec: Double?
    public var dryRunCheckout: Bool
}

/// Only the fields the app may change. nil = leave unchanged.
public nonisolated struct ShoppingProfilePatch: Codable, Hashable, Sendable {
    public var countryCode: String?
    public var postalCode: String?
    public var autoBuyUndoMaxMinor: Int?
    public var instantConfirmMaxMinor: Int?
    public var includeClubPricing: Bool?
    public var maskedPaymentSummary: String?
    public var shippingSummary: String?
    public var defaultSizes: [String: String]?
    public var dryRunCheckout: Bool?
    public var aiConsent: Bool?

    public init(
        countryCode: String? = nil,
        postalCode: String? = nil,
        autoBuyUndoMaxMinor: Int? = nil,
        instantConfirmMaxMinor: Int? = nil,
        includeClubPricing: Bool? = nil,
        maskedPaymentSummary: String? = nil,
        shippingSummary: String? = nil,
        defaultSizes: [String: String]? = nil,
        dryRunCheckout: Bool? = nil,
        aiConsent: Bool? = nil
    ) {
        self.countryCode = countryCode
        self.postalCode = postalCode
        self.autoBuyUndoMaxMinor = autoBuyUndoMaxMinor
        self.instantConfirmMaxMinor = instantConfirmMaxMinor
        self.includeClubPricing = includeClubPricing
        self.maskedPaymentSummary = maskedPaymentSummary
        self.shippingSummary = shippingSummary
        self.defaultSizes = defaultSizes
        self.dryRunCheckout = dryRunCheckout
        self.aiConsent = aiConsent
    }
}

// MARK: - Capture

public nonisolated struct OcrBlock: Codable, Hashable, Sendable {
    public let text: String
    public let x: Double
    public let y: Double
    public let width: Double
    public let height: Double

    public init(text: String, x: Double, y: Double, width: Double, height: Double) {
        self.text = text
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public nonisolated struct CaptureRequest: Codable, Hashable, Sendable {
    public let runID: String
    public let triggerSource: TriggerSource
    public let thumbnailFilename: String
    public let imageBase64: String?
    public let screenshotAspectRatio: Double?
    public let sourceURL: String?
    public let ocrBlocks: [OcrBlock]?
    public let gtins: [String]?
    public let onDeviceHint: String?

    public init(
        runID: String,
        triggerSource: TriggerSource,
        thumbnailFilename: String,
        imageBase64: String? = nil,
        screenshotAspectRatio: Double? = nil,
        sourceURL: String? = nil,
        ocrBlocks: [OcrBlock]? = nil,
        gtins: [String]? = nil,
        onDeviceHint: String? = nil
    ) {
        self.runID = runID
        self.triggerSource = triggerSource
        self.thumbnailFilename = thumbnailFilename
        self.imageBase64 = imageBase64
        self.screenshotAspectRatio = screenshotAspectRatio
        self.sourceURL = sourceURL
        self.ocrBlocks = ocrBlocks
        self.gtins = gtins
        self.onDeviceHint = onDeviceHint
    }
}

public nonisolated struct ActivityAttributesPayload: Codable, Hashable, Sendable {
    public let runID: String
    public let chainGeneration: Int
    public let thumbnailFilename: String
}

public nonisolated struct CaptureResponse: Codable, Hashable, Sendable {
    public let runID: String
    public let contentState: PurchaseContentState
    public let attributes: ActivityAttributesPayload
    public let candidates: [DisambiguationCandidate]
}

public nonisolated struct ConfigurationPatch: Codable, Hashable, Sendable {
    public var variations: [String: String]?
    public var selectedOfferId: String?

    public init(variations: [String: String]? = nil, selectedOfferId: String? = nil) {
        self.variations = variations
        self.selectedOfferId = selectedOfferId
    }
}

public nonisolated enum SimulatedEvent: String, Codable, Hashable, CaseIterable, Sendable {
    case threeDS = "three_ds"
    case priceDrift = "price_drift"
    case shipped, delivered, rotate
}

public nonisolated struct APIErrorBody: Codable, Hashable, Sendable {
    public let error: String
    public let code: String
}

// MARK: - Bake-off

public nonisolated enum BakeoffStage: String, Codable, Hashable, CaseIterable, Sendable {
    case vision
    case visualSearch = "visual_search"
    case priceFeeds = "price_feeds"
    case fxTax = "fx_tax"
    case checkout
    case deepLinks = "deep_links"

    public var title: String {
        switch self {
        case .vision: return "Vision"
        case .visualSearch: return "Visual search"
        case .priceFeeds: return "Price feeds"
        case .fxTax: return "FX & tax"
        case .checkout: return "Checkout"
        case .deepLinks: return "Links"
        }
    }
}

public nonisolated struct BakeoffProviderStat: Codable, Hashable, Identifiable, Sendable {
    public let providerId: String
    public let displayName: String
    public let stage: BakeoffStage
    public let live: Bool
    public let missingEnv: [String]
    public let runs: Int
    public let matchRatePpm: Int?
    public let medianLatencyMs: Int?
    public let costPer1kMicroUsd: Int?
    public let failureRatePpm: Int?
    public let priceAccuracyRatePpm: Int?
    public let listPricePer1kDisplay: String
    public var id: String { providerId }
}

public nonisolated struct BakeoffLastCapture: Codable, Hashable, Sendable {
    public let runID: String
    public let title: String
    public let thumbnailFilename: String
    public let productImageURL: String?
    public let agreed: Int
    public let total: Int
    public let priceWithinToleranceCount: Int
}

public nonisolated struct BakeoffSummaryResponse: Codable, Hashable, Sendable {
    public let stage: BakeoffStage
    public let captureCount: Int
    public let leader: BakeoffProviderStat?
    public let providers: [BakeoffProviderStat]
    public let lastCapture: BakeoffLastCapture?
    public let liveCount: Int
    public let offlineCount: Int
}

public nonisolated struct BakeoffReplayResponse: Codable, Hashable, Sendable {
    public let replayedCaptures: Int
    public let providerRunsRecorded: Int
}

// MARK: - Legal

public nonisolated enum PressBuyLegalDisclosures {
    public nonisolated struct Section: Identifiable, Hashable, Sendable {
        public let id: String
        public let title: String
        public let body: String
    }

    public static let inlineCheckoutSummary =
        "By confirming, you authorise PressBuy to submit this order as your software agent using your pre-approved payment credential. Cancellation after merchant submission is not guaranteed. Cross-border landed totals include estimated GST/VAT, duty, and statutory border fees."

    public static let allSections: [Section] = [
        Section(
            id: "cancellation",
            title: "1. Order Cancellation Terms",
            body: "Tapping Cancel Order during the pre-submission Undo / Confirm window immediately voids the run with $0.00 charged. Once checkout enters payment submission or reaches Order Confirmed, PressBuy transmits an automated cancellation request if supported by the merchant, but cancellation depends on the merchant's dispatch cutoff and returns policy. Unconfirmed holds expire on their own after 90 seconds at no cost."
        ),
        Section(
            id: "pricing_vendors",
            title: "2. Pricing, FX, Customs & Multi-Vendor Comparisons",
            body: "PressBuy separates standard catalogue prices from promotional, coupon and club prices and models regional landed totals: US ZIP sales tax; UK 20% VAT and, above £135, import duty and carrier clearance; Australia 10% GST, GST on low-value imports up to A$1,000, and above A$1,000 customs duty, ABF Import Processing Charges, DAFF biosecurity fees and estimated carrier brokerage. Foreign-currency totals include your card's estimated FX spread. Totals are estimates until the merchant confirms them; if the checkout total exceeds the estimate by more than 5% plus $3.00, PressBuy stops and asks you. Cross-border imports may lack a domestic manufacturer warranty and may differ in mains voltage or plug. Listings that are bundles, multi-packs, refurbished or electrically incompatible are excluded from the comparison and shown separately with the reason."
        ),
        Section(
            id: "three_ds_payments",
            title: "3. 3D Secure (3DS) & Non-Custodial Payment Verification",
            body: "Your card issuer or the merchant may require 3D Secure verification after you tap Confirm Buy. Verification runs in an isolated system browser session directly with your bank or with Crossmint's PCI DSS Level 1 vault. PressBuy never sees, logs or stores card numbers, security codes or one-time passcodes, and never holds your funds."
        ),
        Section(
            id: "continuous_window",
            title: "4. 7h 50m Continuous Live Tracking Window & Push/Battery Disclosures",
            body: "iOS limits a single Live Activity to 8 hours. When Continuous Live Tracking is on for an order, PressBuy ends and restarts the Dynamic Island session every 7 hours 50 minutes by push notification until delivery completes. Renewals use background push and a small amount of battery, and may briefly show on the Lock Screen. You can pause or resume this at any time on the order screen. Apple Wallet order tracking keeps working while it is paused."
        ),
        Section(
            id: "terms_of_purchase",
            title: "5. Terms of Purchase, Merchant-of-Record Status & Statutory Consumer Guarantees",
            body: "PressBuy acts only as your user-directed checkout agent. The store you buy from is the Merchant of Record and is responsible for the goods, delivery, returns and refunds. \"Open in Store App\" links may earn PressBuy an affiliate commission at no extra cost to you; they never change which price you are shown. Nothing here limits guarantees that cannot be excluded by law, including the consumer guarantees under the Australian Consumer Law, the UK Consumer Rights Act 2015 and applicable US state law. PressBuy only purchases physical goods and services used outside the app; digital content is not sold through PressBuy."
        ),
    ]
}
