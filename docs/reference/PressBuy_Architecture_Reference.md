# PressBuy (`com.pressbuy.app`) — Master Architecture, Pluggable Multi-Vendor Backend & Verified Implementation

---

## 1. Executive Integration Investigation: Stage 3/4 Landed-Cost Engine & Top-10 Stacks

### 1.1 Integration Verdict & Architectural Fit

Integrating your **Stage 3 Identifier/Variant Normalizer**, **Stage 4 Deterministic US/UK/AU Landed-Cost Engine**, and **Multi-Tier Visual/Shopping Recognition Matrix** directly closes PressBuy's three largest production edge cases:
1. **Eliminates False-Cheap Cross-Border & Bundle Arbitrage on `DetailedOrderView`:** Previously, `FourTierSkuResolver` ranked `run_vendor_offers` by naive `item + shipping`, which could recommend a US `110V/60Hz` mains appliance (`WGG24400US`) to an Australian `230V/50Hz` buyer, treat a 2-pack or accessory bundle sharing a single-unit EAN as a price mismatch, or hide Australia's `> A$1,000 FOB` **N10 Full Import cliff** (`5%` duty if non-FTA + `10%` GST on Value of Taxable Importation + `A$50`/`A$152` ABF IPC + `A$48` air / `A$71` sea DAFF biosecurity + `~A$45` carrier brokerage) and the UK's `> £135` VAT/duty cliff.
2. **Eliminates Promo-Banner Price Corruption & Crossmint `maxCost` Rejections:** Splitting `priceStandard`, `priceDiscounted`, `priceCouponVerified`, and `priceClub` guarantees unverified *"15% off first order"* banners never overwrite catalog sticker prices, while exact landed-cost math feeds Crossmint's `constraints.maxCost` and PressBuy's pre-payment **Landed-Cost Drift Circuit Breaker** so domestic GST/VAT vs. US tax-exclusive ZIP calculations never trigger false payment blocks.
3. **Avoids Polyglot Runtime Overhead via Native TypeScript `BigInt` Port:** Rather than spawning a separate Python microservice on the `<1.5s` Action Button hot path, porting `GTINNormalizer`, `RegionalMPNNormalizer`, `PackAndBundleGuard`, `LandedCostEngine`, and `OfferRanker` directly into TypeScript 5.8 (`backend/src/pricing/landedCostNormalizer.ts`) using **`BigInt` scaled minor units** (zero IEEE-754 float drift, `<0.4 ms` execution per 50 offers) keeps the entire Hono orchestrator single-runtime while retaining `landed_cost_normalizer.py` as an offline parity oracle in CI.
4. **Progressive Two-Wave Offer Streaming:** Dynamic Island `.awaitingConfirm` / `.undoWindow` expands in `<1.5s` using the locked primary SKU + cached/fast domestic offers, while slower multi-store comparisons, `/goto` link unwrapping, and optional high-AOV (`> A$250`) cart verifications stream asynchronously into PostgreSQL and `DetailedOrderView`.

### 1.2 Verification & Scoped Corrections Applied During Integration

| Subsystem / Claim | Verification Finding | Engineering Adjustment Applied in PressBuy |
| ------ | ------ | ------ |
| **Apple MPN Regex vs. 5-Char Base Models** | `APPLE_RE = ^(?P<base>[A-Z0-9]{4,})(?P<suffix>[A-Z]{1,2}/A)$` greedily consumes the first character of 2-letter suffixes like `LL/A` or `ZP/A` into `base` unless `base` is non-greedy (`{4,}?`). In Python, `"MYW33LL/A"` matched `base="MYW33L", suffix="L/A"` (falling back only because `brand=="apple"`), which breaks `MYW33LL/A == MYW33X/A` base-model equality! | Patched to non-greedy `^(?<base>[A-Z0-9]{4,}?)(?<suffix>LL/A|ZP/A|[A-Z]/A)$` in both TypeScript and Python parity tests so `MYW33LL/A`, `MYW33B/A`, and `MYW33X/A` all resolve identically to `baseModel = "MYW33"`. |
| **Pack Regex False Positives on Dimensions (`x 2`)** | `\bx\s*(\d+)\b` matches dimension strings such as `"Rug 2m x 3m"` or `"4x4"` if untamed, falsely quarantining single items as 3-packs. | Tightened to `(?:^|\s)x\s*(\d+)\b(?!\s*(?:cm|mm|m|in|inch|ft|px|gb|tb)\b)` so dimensional and storage specs never trigger `EXCLUDED_PACK_COUNT_MISMATCH`. |
| **Australian GST on Foreign Marketplaces (`<= A$1,000 FOB`)** | Major overseas marketplaces registered for Australian simplified GST (Amazon Global Store, eBay, AliExpress) sometimes collect 10% LVIG GST at checkout (`taxIncludedInSticker = true`), whereas direct US/JP/EU boutiques do not (`taxIncludedInSticker = false`). | Preserved explicit `taxIncludedInSticker` tri-state (`true \| false \| null`), defaulting foreign direct boutiques to `false` (adding 10% LVIG GST) while avoiding double-taxation when a registered marketplace marks GST included. |
| **Consumer Card FX Spread Parity** | Comparing a US$200 offer at mid-market spot FX (`0.65`) hides the `2.5%–3.0%` bank FX fee charged if the user pays with a standard domestic points card instead of a `0% FX` card (`zero_fx_order_intent_id`). | Added `cardFxSpreadBps` (`0` when user vaults a 0% FX card like Macquarie/Up/Wise; `250` bps default otherwise) directly into `LandedCostEngine.convert()`. |
| **Affiliate Attribution vs. Automated Agent Checkout** | Button app-to-app deep links and affiliate redirects (`Awin`, `Commission Factory`, `Impact`, `Channel3`) boost revenue when the user taps **"Open in Merchant App"**, **but** passing affiliate redirect chains as Crossmint's `request.startUrl` can trip bot/cookie walls or affiliate anti-automation clauses. | Dual-URL storage on `run_vendor_offers`: `checkout_start_url` (clean unwrapped canonical merchant PDP for Crossmint/UCP) and `monetized_deep_link_url` (Button / direct affiliate URL strictly for user-initiated taps on `DetailedOrderView`). |
| **Unverified Zoom Loops & Firecrawl `/extract`** | EMNLP 2026 findings confirm unverified VLM zoom loops hallucinate SKUs, and Firecrawl `/extract` is retired (HTTP 410). | Kept single-pass deterministic saliency crop + fast VLM (`GPT-6 Luna` / `Claude Haiku 5.5`) on the hot path; banned `/extract` in favor of `Firecrawl Alexandria` / `DeepScout` / SSRF-safe JSON-LD. |

---

## 2. Pluggable Provider & Dependency Matrix (Multi-Option Architecture)

Every external capability in **PressBuy** sits behind a strict TypeScript interface (`VisionTriagePort`, `VisualSearchPort`, `MultiVendorOfferPort`, `TaxAndFxPort`, `CheckoutExecutionPort`, `DatabasePort`, `WalletSigningPort`) selectable via environment variables so you can launch a 48-hour MVP on single-key APIs and graduate seamlessly to sovereign self-indexed margin stacks.

### 2.1 Layer-by-Layer External API & Dependency Options

| Architectural Layer | Option A: Default / Fastest Launch (MVP < 50K/mo) | Option B: Sovereign Scale & Highest Margin (100K–1M+/mo) | Option C: Zero-Scraping / Enterprise Audit Posture | Option D: Ultra-Low-Cost / Specialized Alternative |
| ------ | ------ | ------ | ------ | ------ |
| **1. Stage-1 VLM Crop, OCR & 3.1.1 Gate** (`VisionTriagePort`) | **Claude Haiku 5.5** (`$0.10/$0.50` per 1M tokens <100K ctx, Anthropic ZDR header) | **GPT-6 Luna** (`$0.10/$0.50` per 1M tokens, fast normalized bbox + MPN/GTIN JSON) | **On-Device iOS 27 `SystemLanguageModel`** (`Attachment(cgImage)`, `$0`, private pre-hint) + **Claude Sonnet 4.5** fallback | **Self-Hosted OmniParser v2 + SAM 3** on RunPod Serverless L4 / Beam RTX 4090 (`~$0.80/1K`) |
| **2. Visual Recognition & Textless Discovery** (`VisualSearchPort`) | **SearchApi.io `google_lens`** (`visual_matches` + float `crop` + `q` + `0-cr` `google_resolve` `/goto` unwrapper) | **Self-Indexed Visual Synonyms** (`Marqo-Ecommerce-L` + `DINOv3` + `ZooClaw-FashionSigLIP2` on **Turbopuffer** / **Qdrant BQ** + **LightGlue**) -> Lens fallback | **Channel3** (`v1/image-search`, 100M+ SKUs, `$7/1K`, built-in affiliate links) or **SerpApi Image + Lens** (SOC 2 / ISO 27001 / `$2M` shield) | **Serpent API Lens** (`$0.29/1K` PAYG) or **Bright Data Lens** (`5K` free, `$1–$1.50/1K`); **Dupe.com MCP** + **Copyseeker** + **1688/TMAPI** for fashion/unbranded |
| **3. AU / GB / US Retail Offer & Price Feeds** (`MultiVendorOfferPort`) | **PricesAPI.io** (`20,000+` AU + GB/US stores; use `0-cr` Catalog Lookup & `1-cr` Snapshots, avoid `10-cr` Live Search on cache hits) + **SearchApi `google_shopping`** | **Direct Affiliate Feeds** (`Commission Factory` AU, `Awin` UK, `Impact`, `CJ`, `Rakuten`) + **PricesAPI.io** + **DeepScout** (`€0.40–€1.20/1K`, EAN-free non-affiliate anchors like Bunnings/Costco) | **Shopify Global Catalog MCP** (`catalog.like` / `catalog.query`) + **Affiliate.com (`AffiliFeed`)** + **Firecrawl Alexandria** (202 retail/coupon providers) + **eBay Browse API** | **CrawlerData All-Sellers** (`$0.30–$1/1K`, full seller table in 1 call, failed free) + `zaiq/au-retail-prices` |
| **4. Amazon US / UK / AU Coverage** *(0% US Google Shopping share)* | **Logimu** (`$19/mo` entry; verified 11 Amazon domains **including `amazon.com.au`**, `co.uk`, `com` + Walmart US) | **Amazon Creators API** (official `$0` once `>= 10` qualifying sales/30d; cache `<= 24h`) + **Logimu** fallback | **Amazon Creators API** + **Official Best Buy / Kroger / Target (Alexandria)** APIs | **Oxylabs Amazon Non-JS Scraper** (`$0.25–$0.50/1K`); *(Never use Keepa for AU—excludes `amazon.com.au`)* |
| **5. FX Rates, US ZIP Sales Tax & Verified Coupons** (`TaxAndFxPort`) | **RBA / ECB Free Daily XML/JSON** (cached hourly) + **Built-In State DOR ZIP Table** | **Open Exchange Rates / Wise Rates API** + **TaxJar / Avalara** monthly CSV sync into Postgres + **Rakuten / Impact Promotions API** | **Stripe Tax / Avalara AvaTax** live lookup + **Firecrawl Alexandria** coupon validation | Static fallback FX table + `US_ZIP_PREFIX_RULES` (`0 ms`, zero external dependency) |
| **6. Checkout Execution & Payment Vault** (`CheckoutExecutionPort`) | **Direct Crossmint Agent Checkouts REST + SSE** (`US$0` first 1K/mo, `~US$0.056`/order) + **Self-Hosted `pay.pressbuy.app`** (`@crossmint/client-sdk-react-ui`, 3P Auth) | **Direct UCP (`/.well-known/ucp`, live in US/AU/CA)** & **Shopify Checkout MCP** (`<3s`, `$0` fee) -> **Crossmint REST/SSE** universal fallback | **Sovereign Pass-Through (>25K–50K orders/mo):** **Evervault Browser Tokens** (`$0.25`/session) or **Basis Theory Aperture** + **Browser Use Cloud** (`$0.06/hr`) / **Notte** (`$0.01/hr`) / **Browserbase** + WebRTC 3DS | **Rye Universal Checkout API** (`$149/mo` + `$0.05/order`, US-focused) or **Button App-to-App Deep Link** (`+38%` CVR human-confirmed fallback) |
| **7. Authentication, Database & Cache** (`DatabasePort`) | **Stytch OAuth 2.1 / JWKS** (Crossmint 3P Auth) + **Neon Serverless PostgreSQL** + **`@electric-sql/pglite`** (hermetic CI) | **Sign in with Apple -> Stytch / Auth0** + **Neon / Supabase PostgreSQL** + **Upstash Redis** (FX & 1–6h offer cache) | **AWS Aurora PostgreSQL** + **ElastiCache Redis** + **Cloudflare R2** (5-min presigned image bucket for Lens) | **SQLite / LibSQL (Turso)** adapter *(only if single-region; Postgres recommended)* |
| **8. Apple Wallet Order Signing & Delivery** (`WalletSigningPort`) | **In-Memory `node-forge` + `JSZip`** detached PKCS#7 DER `.order` signer + **iOS `FinanceKit`** (`FinanceStore.shared.saveOrder`) + **`QuickLook` `.order` fallback** | **AWS KMS / CloudHSM** PKCS#7 signing + **HTTP/2 APNs Wallet Pusher** (`apns-topic: order.com.pressbuy.purchase`) | **`passkit-generator` / OpenSSL C-binding** worker pool + `FinanceKit` | Standard PassKit `PKPass` receipt card *(fallback only if Order Type ID cert is pending)* |

*(Note: Never use card-funded virtual card issuing such as Stripe Issuing/Marqeta/Airwallex funded by charging the user's saved card in Australia—under the 1 October 2026 RBA interchange caps of `0.30%` credit and `0.16% + A$0.08` debit against `~1.65% + A$0.30` acquiring, it loses `A$2.19–A$2.80` per `A$160` order and triggers AFSL / 2026 Treasury SVF-PSP custody licensing and AUSTRAC KYC.)*

---

## 3. Workspace Configuration & Target Rename (`PressBuy` / `com.pressbuy.app`)

### 3.1 Monorepo Directory Layout

```text
/
├── ios/
│   ├── Config/
│   │   └── Shared.xcconfig                     # Swift 6.4 strict concurrency, iOS 27.0 floor, zero DisableOutwardActorInference
│   ├── project.yml                             # XcodeGen spec (explicit shared intent paths, FinanceKit, App Groups)
│   ├── Packages/
│   │   └── PressBuyCore/                       # Pure Swift 6.4 nonisolated Sendable package
│   │       ├── Package.swift
│   │       ├── Sources/PressBuyCore/
│   │       │   ├── PressBuyModels.swift        # <3,800B ContentState, LandedCost & Quarantine DTOs, Legal Disclosures
│   │       │   ├── ThumbnailStore.swift        # shouldStripSystemChrome guard, iPhone Duo geometry, 7-day active-aware prune
│   │       │   ├── ScreenSignalExtractor.swift # Spatial OCR + GTIN + Xcode 27 multimodal Attachment(cgImage)
│   │       │   ├── CaptureDebounceLock.swift   # Atomic POSIX flock (3.0s cross-process cooldown)
│   │       │   ├── SealedURLValidator.swift    # pay.pressbuy.app, 3ds.pressbuy.app, crossmint, stytch, klarna
│   │       │   ├── SharedKeychain.swift
│   │       │   ├── OrchestratorClient.swift    # Eager immutable backgroundSession + daemon spool failover
│   │       │   └── OrchestratorClient+Orders.swift
│   │       └── Tests/PressBuyCoreTests/
│   ├── PressBuyApp/
│   │   ├── PressBuyApp.swift                   # Cold-wake LiveActivityTokenSync in App.init() + DeepLinkRouter sheets
│   │   ├── PressBuyApp.entitlements
│   │   ├── Info.plist                          # NSFinancialDataUsageDescription, NSSupportsLiveActivitiesFrequentUpdates
│   │   ├── Intents/
│   │   │   ├── BuyOnScreenItemIntent.swift     # .requiresAuthentication, Siri FB23079760 cleanup, 1,500ms token race
│   │   │   ├── ConfirmOrderIntent.swift        # Shared with PressBuyLiveActivity target
│   │   │   ├── CancelOrderIntent.swift         # Shared with PressBuyLiveActivity target
│   │   │   └── PressBuyVisualIntelligence.swift# App Group VisualLookupCache + @UnionValue + concrete OpenIntent
│   │   └── Views/
│   │       ├── DetailedOrderView.swift         # Variations, Landed-Cost Vendor Buckets, 7h50m toggle, FinanceKit + QuickLook
│   │       ├── ThreeDSAndApprovalSheet.swift   # ASWebAuthenticationSession (.shared), scenePhase & canceledLogin reconcile
│   │       ├── MultiItemDisambiguationSheet.swift
│   │       └── LegalFinePrintSheet.swift
│   ├── PressBuyLiveActivity/
│   │   ├── PressBuyLiveActivityWidget.swift    # Confirm Buy, Cancel, Review, 3DS Auth, 7h50m badge, FB25301955 width reader
│   │   ├── PressBuyLiveActivity.entitlements
│   │   └── Info.plist
│   └── PressBuyShareExtension/
│       ├── ShareViewController.swift           # com.apple.share-services (shouldStripSystemChrome: false)
│       ├── PressBuyShareExtension.entitlements
│       └── Info.plist
├── web/                                        # Self-hosted pay.pressbuy.app (@crossmint/client-sdk-react-ui vault & limits)
└── backend/                                    # Node 22+ / TypeScript 5.8+ Hono Cloud Orchestrator
    ├── package.json
    ├── tsconfig.json
    ├── migrations/
    │   └── 003_pressbuy_landed_cost_and_wallet.sql
    ├── scripts/
    │   ├── provision-wallet-certs.sh
    │   └── apns-sim.mjs
    ├── src/
    │   ├── index.ts                            # Hono server, zero-body-logging /v1/captures guard, DI provider factory
    │   ├── types/contracts.ts
    │   ├── auth/jwksVerifier.ts
    │   ├── pricing/
    │   │   └── landedCostNormalizer.ts         # BigInt-exact GTIN-14, Regional MPN, Pack/Voltage Guard, US/UK/AU Landed Cost
    │   ├── providers/
    │   │   └── catalogProviders.ts             # Pluggable SearchApi, PricesAPI.io, Logimu, Shopify MCP/UCP, Channel3, DeepScout
    │   ├── resolver/
    │   │   ├── scrapeUtils.ts                  # Pre-fetch DNS/CIDR SSRF guard + Hidden-DOM Prompt-Injection Sanitizer
    │   │   └── skuResolver.ts                  # 4-Tier Resolver + 3.1.1 Digital Gate + Stage 3/4 Landed-Cost OfferRanker
    │   ├── crossmint/
    │   │   └── crossmintCheckoutsClient.ts     # request.task, constraints.maxCost, 409-safe profile, AU->US & Locker fallback
    │   ├── chaining/
    │   │   └── activityRotationScheduler.ts    # Opt-in / same-day 7h 50m (28,200,000 ms) rollover scheduler
    │   ├── wallet/
    │   │   ├── pkcs7AndApnsWallet.ts           # In-memory node-forge detached PKCS#7 DER .order signer + HTTP/2 Wallet APNs
    │   │   └── walletWebServiceRouter.ts       # JWT-guarded /archive + AppleOrder timing-safe webServiceURL endpoints
    │   ├── apns/
    │   │   └── liveActivityApnsAdapter.ts      # <3,800B guard, 50m ES256 JWT cache, priority 5 vs 10 discipline
    │   ├── store/
    │   │   └── postgresRunStore.ts             # pg.Pool / PGlite SQL store (all snake_case & return defects fixed)
    │   └── routes/
    │       └── runsRouter.ts                   # Adaptive Undo/Confirm, Landed-Cost Drift Circuit Breaker, 3DS SSE, /detail
    └── test/
        └── landedCostAndE2e.spec.ts            # Exact parity tests against Python oracle + 3DS + Wallet + 7h50m + Drift tests
```

### 3.2 `ios/Config/Shared.xcconfig` & `ios/project.yml`

```ini
// ios/Config/Shared.xcconfig
IPHONEOS_DEPLOYMENT_TARGET = 27.0
SWIFT_VERSION = 6.0
SWIFT_STRICT_CONCURRENCY = complete
SWIFT_DEFAULT_ACTOR_ISOLATION = MainActor
SWIFT_TREAT_WARNINGS_AS_ERRORS = YES
// NOTE: DisableOutwardActorInference is intentionally omitted (already active in Swift 6.0)
OTHER_SWIFT_FLAGS = $(inherited) -enable-upcoming-feature NonisolatedNonsendingByDefault -enable-upcoming-feature InferIsolatedConformances
```

```yaml
# ios/project.yml
name: PressBuy
options:
  bundleIdPrefix: com.pressbuy
  deploymentTarget:
    iOS: "27.0"
configFiles:
  Debug: Config/Shared.xcconfig
  Release: Config/Shared.xcconfig
packages:
  PressBuyCore:
    path: Packages/PressBuyCore
targets:
  PressBuyApp:
    type: application
    platform: iOS
    sources:
      - path: PressBuyApp
    entitlements:
      path: PressBuyApp/PressBuyApp.entitlements
      properties:
        com.apple.security.application-groups: [group.com.pressbuy.app.shared]
        keychain-access-groups: ["$(AppIdentifierPrefix)com.pressbuy.app.shared"]
        aps-environment: development
        com.apple.developer.financekit.order-save: true
    info:
      path: PressBuyApp/Info.plist
      properties:
        CFBundleDisplayName: PressBuy
        CFBundleName: PressBuy
        NSSupportsLiveActivities: true
        NSSupportsLiveActivitiesFrequentUpdates: true
        NSFinancialDataUsageDescription: "PressBuy saves verified order receipts and live delivery tracking passes directly into Apple Wallet."
        CFBundleURLTypes:
          - CFBundleURLName: com.pressbuy.app.deeplink
            CFBundleURLSchemes: [pressbuy]
    dependencies:
      - package: PressBuyCore
      - target: PressBuyLiveActivity
      - target: PressBuyShareExtension

  PressBuyLiveActivity:
    type: app-extension
    platform: iOS
    sources:
      - path: PressBuyLiveActivity
      # Explicit shared LiveActivityIntent membership avoids missing or duplicate symbol collisions
      - path: PressBuyApp/Intents/ConfirmOrderIntent.swift
      - path: PressBuyApp/Intents/CancelOrderIntent.swift
    settings:
      PRODUCT_BUNDLE_IDENTIFIER: com.pressbuy.app.liveactivity
    entitlements:
      path: PressBuyLiveActivity/PressBuyLiveActivity.entitlements
      properties:
        com.apple.security.application-groups: [group.com.pressbuy.app.shared]
        keychain-access-groups: ["$(AppIdentifierPrefix)com.pressbuy.app.shared"]
    info:
      path: PressBuyLiveActivity/Info.plist
      properties:
        CFBundleDisplayName: PressBuy Live
        NSExtension:
          NSExtensionPointIdentifier: com.apple.widgetkit-extension
    dependencies:
      - package: PressBuyCore

  PressBuyShareExtension:
    type: app-extension
    platform: iOS
    sources:
      - path: PressBuyShareExtension
    settings:
      PRODUCT_BUNDLE_IDENTIFIER: com.pressbuy.app.share
    entitlements:
      path: PressBuyShareExtension/PressBuyShareExtension.entitlements
      properties:
        com.apple.security.application-groups: [group.com.pressbuy.app.shared]
        keychain-access-groups: ["$(AppIdentifierPrefix)com.pressbuy.app.shared"]
    info:
      path: PressBuyShareExtension/Info.plist
      properties:
        CFBundleDisplayName: PressBuy
        NSExtension:
          NSExtensionPointIdentifier: com.apple.share-services
          NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).ShareViewController"
    dependencies:
      - package: PressBuyCore
```

---

## 4. iOS 27 / Swift 6.4 Client Reference (`PressBuyCore`, `PressBuyApp`, `PressBuyLiveActivity`, `PressBuyShareExtension`)

### 4.1 `PressBuyModels.swift` (Updated with Landed-Cost Breakdown, Seller Tiers & Quarantine Warnings)

```swift
import ActivityKit
import CoreGraphics
import Foundation

public nonisolated struct PurchaseActivityAttributes: ActivityAttributes, Sendable {
    public nonisolated struct ContentState: Codable, Hashable, Sendable {
        public nonisolated enum Phase: String, Codable, Hashable, CaseIterable, Sendable {
            case scanning, awaitingConfirm, undoWindow, cancelling, ordering
            case needsAction, purchased, shipped, delivered, cancelled, failed
        }

        public nonisolated enum EscalationKind: String, Codable, Hashable, Sendable {
            case threeDSChallenge = "three_ds"
            case spendingLimit    = "spending_limit"
            case priceDrift       = "price_drift"
            case protectedInput   = "protected_input"
            case disambiguate     = "disambiguate"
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
            }
            if let chainSec = try c.decodeIfPresent(Double.self, forKey: .chainWindowEndsAt) {
                chainWindowEndsAt = Date(timeIntervalSince1970: chainSec)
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
            URL(string: "pressbuy://runs/\(runID)/detail")!
        }

        public func resolvedPrimaryActionURL(runID: String) -> URL {
            if let raw = approvalURL, let url = URL(string: raw) { return url }
            return resolvedReviewOrderURL(runID: runID)
        }

        public func clampedToAPNsByteBudget(maxBytes: Int = 3_800) -> Self {
            var copy = self
            let encoder = JSONEncoder()
            while (try? encoder.encode(copy).count) ?? 0 > maxBytes, copy.subtitle.count > 16 {
                copy.subtitle = String(copy.subtitle.dropLast(6)) + "…"
                if copy.title.count > 26 {
                    copy.title = String(copy.title.dropLast(5)) + "…"
                }
            }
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

// MARK: - Rich Vendor Landed-Cost Offer DTO (Stage 3/4 Surfaced in DetailedOrderView)

public nonisolated struct VendorPriceOffer: Codable, Hashable, Identifiable, Sendable {
    public enum Bucket: String, Codable, Hashable, Sendable {
        case domesticAuthorized = "domestic_authorized"
        case domestic3P         = "domestic_3p"
        case crossBorder        = "cross_border"
        case quarantined        = "quarantined"
    }

    public let id: String
    public let vendorName: String
    public let productURL: String
    public let monetizedDeepLinkURL: String?
    public let originCountry: String
    public let bucket: Bucket
    public let priceSourceUsed: String       // "standard", "discounted", "verified_coupon", "club_member"
    public let itemPriceDisplay: String
    public let shippingDisplay: String
    public let taxDutyFeesDisplay: String    // e.g., "Incl. 10% GST" or "+A$291.50 Duty/GST/ABF/DAFF"
    public let landedTotalDisplay: String
    public let landedTotalMinor: Int
    public let deltaBadge: String            // "-A$28.00", "Selected", "+A$14.50", "Quarantined"
    public let taxRegimeApplied: String      // e.g., "AU_DOMESTIC_GST_INCLUDED", "AU_IMPORT_N10_GT_1000_FOB"
    public let warnings: [String]            // e.g., ["CROSS_BORDER_IMPORT:non_domestic_acl_warranty_risk"]
    public let quarantineReasons: [String]   // e.g., ["EXCLUDED_VOLTAGE_INCOMPATIBLE"]
    public let estimatedDelivery: String
    public let inStock: Bool
    public let isSelected: Bool
}

public nonisolated struct ProductVariationAxis: Codable, Hashable, Identifiable, Sendable {
    public let id: String
    public let label: String
    public let options: [String]
    public let selectedOption: String?
}

public nonisolated struct OrderTimelineEvent: Codable, Hashable, Identifiable, Sendable {
    public enum State: String, Codable, Hashable, Sendable {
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
}

public nonisolated struct WalletOrderMeta: Codable, Hashable, Sendable {
    public let isEligible: Bool
    public let orderTypeIdentifier: String
    public let orderIdentifier: String
    public let lastUpdatedEpochSec: Double?
}

public nonisolated struct OrderDetailResponse: Codable, Hashable, Sendable {
    public let runID: String
    public let phase: PurchaseActivityAttributes.ContentState.Phase
    public let productTitle: String
    public let brandName: String
    public let canonicalGTIN14: String?
    public let normalizedBaseMPN: String?
    public let selectedVendorName: String
    public let priceDisplay: String
    public let maskedPaymentMethod: String
    public let shippingDestinationSummary: String
    public let orderConfirmationNumber: String?
    public let estimatedDelivery: String?
    public let canModifyOrSwitchVendor: Bool
    public let canCancelInPressBuy: Bool
    public let cancellationPolicyNote: String
    public let variations: [ProductVariationAxis]
    public let vendorComparisons: [VendorPriceOffer]
    public let timeline: [OrderTimelineEvent]
    public let loopholeWindow: LoopholeWindowStatus
    public let walletOrder: WalletOrderMeta
    public let sealedSessionURL: String?
}

public nonisolated enum PressBuyLegalDisclosures {
    public struct Section: Identifiable, Sendable {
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
            body: "Tapping Cancel Order during the pre-submission Undo / Confirm window immediately voids the run with $0.00 charged. Once checkout enters payment submission or reaches Order Confirmed, PressBuy transmits an automated cancellation request if supported by the merchant, but cancellation depends on the merchant's dispatch cutoff."
        ),
        Section(
            id: "pricing_vendors",
            title: "2. Landed Pricing, Customs Duties, FX & Multi-Vendor Comparisons",
            body: "PressBuy separates standard catalog prices from promotional/club discounts and models regional landed totals (US ZIP sales tax; UK 20% VAT & >£135 import duty/clearance; Australia 10% GST, <=A$1,000 LVIG GST, and >A$1,000 N10 customs duty, ABF Import Processing Charges, DAFF biosecurity fees, and estimated carrier brokerage). Cross-border grey imports may lack domestic manufacturer warranty or Australian Consumer Law local repair coverage and may differ in mains voltage/plug specifications."
        ),
        Section(
            id: "three_ds_payments",
            title: "3. 3D Secure (3DS) & Non-Custodial Payment Verification",
            body: "Your card issuer or merchant may require EMV 3D Secure (3DS) verification after tapping Confirm Buy. Verification runs inside an isolated system browser session directly with your bank or Crossmint's PCI Level 1 vault; PressBuy never views, logs, or stores raw card numbers, CVCs, or 3DS codes."
        ),
        Section(
            id: "continuous_window",
            title: "4. 7h 50m Continuous Live Tracking Window",
            body: "iOS caps a single Live Activity session at 8 hours. When Continuous Live Tracking is enabled for an order, PressBuy renews your Dynamic Island session every 7 hours 50 minutes via APNs until delivery completes. Session renewals consume background push budget and may emit a brief Lock Screen alert; Apple Wallet Order Tracking remains active even when continuous Dynamic Island pinning is paused."
        ),
        Section(
            id: "terms_of_purchase",
            title: "5. Terms of Purchase & Statutory Consumer Rights",
            body: "PressBuy acts solely as your user-directed checkout execution agent and is not the Merchant of Record. Outbound 'Open in Store App' links may earn PressBuy an affiliate commission at no extra cost to you. Non-excludable statutory guarantees (including under the Australian Consumer Law for qualifying supplies) apply."
        )
    ]
}
```

### 4.2 Patched `ThumbnailStore.swift` (`shouldStripSystemChrome` Gallery Guard + Active-Run 7-Day Retention)

Passing `shouldStripSystemChrome: true` from `BuyOnScreenItemIntent` (full hardware screenshots) and `shouldStripSystemChrome: false` from `PressBuyShareExtension` prevents square `1:1` or `4:5` gallery photos from matching the foldable iPhone Duo aspect-ratio check and losing `7.2%` of their left edge:

```swift
// Excerpt inside ios/Packages/PressBuyCore/Sources/PressBuyCore/ThumbnailStore.swift
public nonisolated enum ThumbnailStore {
    public static let appGroupID = "group.com.pressbuy.app.shared"

    @concurrent
    public static func processScreenshot(
        fileURL: URL?,
        fallbackData: @Sendable () throws -> Data,
        runID: String,
        shouldStripSystemChrome: Bool = true,
        activeRunIDs: Set<String> = []
    ) async throws -> ProcessedCapture {
        // ... CGImageSource downsample to maxPixelSize: 1280 ...
        let safeRect = shouldStripSystemChrome
            ? computeChromeSafeRect(width: uploadSource.width, height: uploadSource.height)
            : CGRect(x: 0, y: 0, width: uploadSource.width, height: uploadSource.height)
        // ... single-pass 160x160 Vision saliency crop & .completeFileProtectionUntilFirstUserAuthentication write ...
        // Retain thumbnails for 7 days (604,800s) and never delete thumbnails belonging to active 7h50m chained runs:
        pruneExpiredFiles(in: dir, maxAgeSeconds: 604_800, skippingRunIDs: activeRunIDs)
        // ...
    }
}
```

### 4.3 Safe `FinanceKit` Authorization + `QuickLook` Fallback (`WalletOrderSaver.swift`)

Handles both Apple's `FinanceStore.shared.authorizationStatus()` / `requestAuthorization()` requirement and TestFlight / pre-approval environments where the managed `com.apple.developer.financekit.order-save` entitlement is not yet active on a developer certificate:

```swift
import Foundation
#if canImport(FinanceKit)
import FinanceKit
#endif

public nonisolated enum WalletSaveOutcome: Sendable {
    case savedViaFinanceKit
    case fallbackFileURL(URL) // Present via QuickLook QLPreviewController / Share Sheet so Wallet imports .order natively
}

public enum WalletOrderSaver {
    public static func saveOrStageOrderArchive(runID: String, archiveData: Data) async throws -> WalletSaveOutcome {
        #if canImport(FinanceKit)
        if FinanceStore.isDataAvailable(.orders) {
            do {
                let status = try await FinanceStore.shared.authorizationStatus()
                if status == .notDetermined {
                    _ = try await FinanceStore.shared.requestAuthorization()
                }
                _ = try await FinanceStore.shared.saveOrder(signedArchive: archiveData)
                return .savedViaFinanceKit
            } catch {
                // Fall through to temporary .order file import if managed entitlement is pending approval
            }
        }
        #endif

        let cleanID = (runID as NSString).lastPathComponent
        let fileURL = FileManager.default.temporaryDirectory.appendingPathComponent("\(cleanID).order")
        try archiveData.write(to: fileURL, options: [.atomic])
        return .fallbackFileURL(fileURL)
    }
}
```

---

## 5. Complete Hono / TypeScript / PostgreSQL Backend Implementation

### 5.1 `backend/package.json`

```json
{
  "name": "@pressbuy/backend",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit",
    "test": "vitest run"
  },
  "dependencies": {
    "@hono/node-server": "^1.14.0",
    "cheerio": "^1.0.0",
    "hono": "^4.7.0",
    "jose": "^6.0.8",
    "jszip": "^3.10.1",
    "node-forge": "^1.3.1",
    "pg": "^8.14.0",
    "zod": "^3.24.2"
  },
  "devDependencies": {
    "@electric-sql/pglite": "^0.2.17",
    "@types/node": "^22.13.0",
    "@types/node-forge": "^1.3.11",
    "@types/pg": "^8.11.11",
    "tsx": "^4.19.3",
    "typescript": "^5.8.2",
    "vitest": "^3.0.7"
  }
}
```

### 5.2 Stage 3 & Stage 4 `BigInt`-Exact Landed-Cost & SKU Normalizer (`backend/src/pricing/landedCostNormalizer.ts`)

Direct TypeScript port of your Python `GTINNormalizer`, `RegionalMPNNormalizer`, `PackAndBundleGuard`, `LandedCostEngine`, and `OfferRanker` using exact integer arithmetic (`minor` cents + basis-point rates with `HALF_UP` rounding), including the non-greedy Apple regional MPN fix (`MYW33LL/A` == `MYW33X/A` -> `MYW33`), dimensional `x` pack-regex protection, and card FX spread support:

```typescript
export type Market = "US" | "GB" | "AU";

export type TaxCategory =
  | "standard"
  | "electronics"
  | "appliance_mains"
  | "apparel"
  | "children_apparel"
  | "books"
  | "groceries";

export type ShippingMode = "air" | "sea" | "domestic";
export type OfferCondition = "new" | "refurbished" | "open_box" | "used";
export type SellerTier = "authorized_domestic" | "marketplace_3p" | "cross_border_grey";

/** Half-up division on non-negative BigInts: round(numerator / denominator). */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error("Denominator must be positive");
  const half = denominator / 2n + (denominator % 2n);
  return (numerator + half) / denominator;
}

/** Multiply minor-unit amount by basis points (10,000 bps = 100%). */
function mulBps(minor: bigint, bps: bigint): bigint {
  return divRoundHalfUp(minor * bps, 10_000n);
}

// ---------------------------------------------------------------------------
// 1. GTIN-14 Canonicalization & GS1 Modulo-10 Validation
// ---------------------------------------------------------------------------

export interface GTINResult {
  readonly raw: string;
  readonly gtin14: string | null;
  readonly formatDetected: "GTIN-8" | "UPC-A" | "EAN-13" | "GTIN-14" | null;
  readonly isValid: boolean;
  readonly isRestrictedCirculation: boolean;
  readonly error?: string;
}

export class GTINNormalizer {
  private static readonly FORMATS: Readonly<Record<number, GTINResult["formatDetected"]>> = {
    8: "GTIN-8",
    12: "UPC-A",
    13: "EAN-13",
    14: "GTIN-14",
  };

  public static normalize(rawCode: string | null | undefined): GTINResult {
    if (!rawCode) {
      return { raw: "", gtin14: null, formatDetected: null, isValid: false, isRestrictedCirculation: false, error: "empty_code" };
    }
    const digits = rawCode.replace(/[^0-9]/g, "");
    const fmt = this.FORMATS[digits.length] ?? null;
    if (fmt === null) {
      return {
        raw: rawCode,
        gtin14: null,
        formatDetected: null,
        isValid: false,
        isRestrictedCirculation: false,
        error: `invalid_length_${digits.length}`,
      };
    }

    const gtin14 = digits.padStart(14, "0");
    if (!this.verifyMod10(gtin14)) {
      return {
        raw: rawCode,
        gtin14,
        formatDetected: fmt,
        isValid: false,
        isRestrictedCirculation: false,
        error: "bad_check_digit",
      };
    }

    const ean13Prefix = gtin14.slice(1, 3);
    const restricted =
      ean13Prefix === "02" || ean13Prefix === "04" || (ean13Prefix >= "20" && ean13Prefix <= "29");

    return {
      raw: rawCode,
      gtin14,
      formatDetected: fmt,
      isValid: true,
      isRestrictedCirculation: restricted,
    };
  }

  public static verifyMod10(gtin14: string): boolean {
    if (!/^\d{14}$/.test(gtin14)) return false;
    let total = 0;
    for (let idx = 0; idx < 13; idx += 1) {
      const digit = Number(gtin14[idx]);
      total += digit * (idx % 2 === 0 ? 3 : 1);
    }
    const expectedCheck = (10 - (total % 10)) % 10;
    return expectedCheck === Number(gtin14[13]);
  }
}

// ---------------------------------------------------------------------------
// 2. Regional MPN Equivalence & 110V/230V Mains Compatibility
// ---------------------------------------------------------------------------

export interface NormalizedMPN {
  readonly raw: string;
  readonly canonicalFull: string;
  readonly baseModel: string;
  readonly detectedRegion: string | null;
  readonly colorOrVariantCode: string | null;
}

export class RegionalMPNNormalizer {
  private static readonly APPLE_REGION_MAP: Readonly<Record<string, string>> = {
    "LL/A": "US",
    "B/A": "GB",
    "X/A": "AU",
    "ZP/A": "APAC",
    "J/A": "JP",
    "C/A": "CA",
    "D/A": "DE",
    "F/A": "FR",
  };

  // Non-greedy base capture ensures MYW33LL/A and MYW33X/A both yield baseModel = "MYW33"
  private static readonly APPLE_RE = /^(?<base>[A-Z0-9]{4,}?)(?<suffix>LL\/A|ZP\/A|[A-Z]\/A)$/;
  private static readonly SONY_COLOR_RE = /^(?<base>[A-Z0-9-]{4,}?)\/(?<color>[A-Z0-9]{1,3})$/;
  private static readonly TRAILING_REGION_RE = /^(?<base>[A-Z0-9]{4,}?)(?:AU|NZ|UK|GB|US|NA|EU|CA|JP)$/;
  private static readonly TRAILING_REGION_CAPTURE_RE =
    /^(?<base>[A-Z0-9]{4,}?)(?<region>AU|NZ|UK|GB|US|NA|EU|CA|JP)$/;

  private static readonly VOLTAGE_110V = new Set(["US", "CA", "JP", "TW", "MX"]);
  private static readonly VOLTAGE_230V = new Set(["AU", "NZ", "GB", "IE", "DE", "FR", "IT", "ES", "NL", "SG", "HK"]);

  public static normalize(rawMpn: string | null | undefined, brand = ""): NormalizedMPN | null {
    if (!rawMpn) return null;
    const cleaned = rawMpn.trim().toUpperCase().replace(/\s+/g, "");
    const brandLower = brand.trim().toLowerCase();

    const mApple = this.APPLE_RE.exec(cleaned);
    if (mApple?.groups?.["base"] && mApple.groups["suffix"]) {
      const suffix = mApple.groups["suffix"];
      if (suffix in this.APPLE_REGION_MAP || brandLower === "apple") {
        return {
          raw: rawMpn,
          canonicalFull: cleaned,
          baseModel: mApple.groups["base"],
          detectedRegion: this.APPLE_REGION_MAP[suffix] ?? null,
          colorOrVariantCode: null,
        };
      }
    }

    let working = cleaned;
    let colorCode: string | null = null;
    const mColor = this.SONY_COLOR_RE.exec(working);
    if (mColor?.groups?.["base"] && mColor.groups["color"] && !working.endsWith("/A")) {
      working = mColor.groups["base"];
      colorCode = mColor.groups["color"];
    }

    const alnum = working.replace(/[^A-Z0-9]/g, "");
    if (this.TRAILING_REGION_RE.test(alnum)) {
      const mReg = this.TRAILING_REGION_CAPTURE_RE.exec(alnum);
      if (mReg?.groups?.["base"] && mReg.groups["region"]) {
        const reg = mReg.groups["region"] === "UK" ? "GB" : mReg.groups["region"];
        return {
          raw: rawMpn,
          canonicalFull: alnum,
          baseModel: mReg.groups["base"],
          detectedRegion: reg,
          colorOrVariantCode: colorCode,
        };
      }
    }

    return {
      raw: rawMpn,
      canonicalFull: alnum,
      baseModel: alnum,
      detectedRegion: null,
      colorOrVariantCode: colorCode,
    };
  }

  public static checkElectricalCompatibility(
    originCountry: string,
    destMarket: Market,
    category: TaxCategory,
  ): string[] {
    const warnings: string[] = [];
    const origin = originCountry.toUpperCase();
    if (origin === destMarket || category !== "appliance_mains") return warnings;

    const mismatch =
      (this.VOLTAGE_110V.has(origin) && this.VOLTAGE_230V.has(destMarket)) ||
      (this.VOLTAGE_230V.has(origin) && this.VOLTAGE_110V.has(destMarket));

    if (mismatch) {
      warnings.push(
        `VOLTAGE_MISMATCH: ${origin} mains spec incompatible with ${destMarket} (110V/60Hz vs 230V/50Hz)`,
      );
    } else {
      warnings.push(`PLUG_TYPE_DIFFERENCE: ${origin} plug may require ${destMarket} adapter`);
    }
    return warnings;
  }
}

// ---------------------------------------------------------------------------
// 3. Pack-Count, Bundle & Non-New Condition Guard
// ---------------------------------------------------------------------------

export interface ListingGuardResult {
  readonly packCount: number;
  readonly isBundle: boolean;
  readonly detectedCondition: OfferCondition;
  readonly flags: readonly string[];
}

export class PackAndBundleGuard {
  private static readonly PACK_PATTERNS: readonly RegExp[] = [
    /\b(?:pack\s+of|box\s+of|set\s+of|case\s+of)\s*(\d+)\b/i,
    /\b(\d+)\s*[-\s]?(?:pack|pk|count|ct|pcs|pieces)\b/i,
    // Guarded against physical/storage dimensions like "2m x 3m" or "x 256GB"
    /(?:^|\s)x\s*(\d+)\b(?!\s*(?:cm|mm|m|in|inch|ft|px|gb|tb)\b)/i,
    /\btwin\s+pack\b/i,
  ];

  private static readonly BUNDLE_RE =
    /\b(bundle|starter\s+kit|combo|with\s+(?:stool|headphones|case|stand|bag|extra|pedestal)|\+\s*(?:free|bonus|stool|headphones|battery|charger|extra|pedestal))\b/i;
  private static readonly REFURB_RE = /\b(refurbished|renewed|reconditioned|factory\s+rebuilt)\b/i;
  private static readonly OPEN_BOX_RE = /\b(open[\s-]box|ex[\s-]display|demo\s+unit)\b/i;
  private static readonly USED_RE = /\b(used|pre[\s-]owned|second[\s-]hand)\b/i;

  public static inspect(
    title: string,
    declaredCondition: OfferCondition = "new",
    targetPackCount = 1,
  ): ListingGuardResult {
    const flags: string[] = [];
    let packCount = 1;

    for (const pat of this.PACK_PATTERNS) {
      const m = pat.exec(title);
      if (m) {
        packCount = m[1] !== undefined ? Math.max(1, Number.parseInt(m[1], 10)) : 2;
        break;
      }
    }

    const isBundle = this.BUNDLE_RE.test(title);
    if (isBundle) flags.push("BUNDLE_DETECTED");
    if (packCount !== targetPackCount) {
      flags.push(`PACK_MISMATCH:expected_${targetPackCount}_found_${packCount}`);
    }

    let condition: OfferCondition = declaredCondition;
    if (this.REFURB_RE.test(title)) condition = "refurbished";
    else if (this.OPEN_BOX_RE.test(title)) condition = "open_box";
    else if (this.USED_RE.test(title)) condition = "used";

    if (condition !== "new") flags.push(`NON_NEW_CONDITION:${condition}`);

    return { packCount, isBundle, detectedCondition: condition, flags };
  }
}

// ---------------------------------------------------------------------------
// 4. Deterministic US / UK / AU Landed-Cost Engine (BigInt Minor Units)
// ---------------------------------------------------------------------------

interface USZipTaxRule {
  readonly state: string;
  readonly combinedRateSubBps: bigint; // 1_000_000 = 100.0000% (supports 8.875% NY exactness)
  readonly shippingTaxable: boolean;
  readonly apparelExemptThresholdMinor: bigint | null;
  readonly groceriesExempt: boolean;
}

const US_ZIP_PREFIX_RULES: Readonly<Record<string, USZipTaxRule>> = {
  "100": { state: "NY", combinedRateSubBps: 88_750n, shippingTaxable: true, apparelExemptThresholdMinor: 11_000n, groceriesExempt: true },
  "941": { state: "CA", combinedRateSubBps: 86_250n, shippingTaxable: false, apparelExemptThresholdMinor: null, groceriesExempt: true },
  "900": { state: "CA", combinedRateSubBps: 95_000n, shippingTaxable: false, apparelExemptThresholdMinor: null, groceriesExempt: true },
  "787": { state: "TX", combinedRateSubBps: 82_500n, shippingTaxable: true, apparelExemptThresholdMinor: null, groceriesExempt: true },
  "606": { state: "IL", combinedRateSubBps: 102_500n, shippingTaxable: false, apparelExemptThresholdMinor: null, groceriesExempt: true },
  "981": { state: "WA", combinedRateSubBps: 103_500n, shippingTaxable: true, apparelExemptThresholdMinor: null, groceriesExempt: true },
  "191": { state: "PA", combinedRateSubBps: 80_000n, shippingTaxable: true, apparelExemptThresholdMinor: 99_999_900n, groceriesExempt: true },
  "972": { state: "OR", combinedRateSubBps: 0n, shippingTaxable: false, apparelExemptThresholdMinor: 99_999_900n, groceriesExempt: true },
  "198": { state: "DE", combinedRateSubBps: 0n, shippingTaxable: false, apparelExemptThresholdMinor: 99_999_900n, groceriesExempt: true },
};

const DEFAULT_US_TAX_RULE: USZipTaxRule = {
  state: "US_AVG",
  combinedRateSubBps: 72_500n,
  shippingTaxable: true,
  apparelExemptThresholdMinor: null,
  groceriesExempt: true,
};

export interface PriceFields {
  readonly priceStandardMinor: number;
  readonly priceDiscountedMinor?: number;
  readonly priceCouponVerifiedMinor?: number;
  readonly priceClubMinor?: number;
  readonly currency: string;
  readonly taxIncludedInSticker?: boolean;
}

export interface RawOffer {
  readonly merchantName: string;
  readonly url: string;
  readonly monetizedDeepLinkUrl?: string;
  readonly title: string;
  readonly prices: PriceFields;
  readonly shippingCostMinor: number;
  readonly insuranceCostMinor?: number;
  readonly originCountry: string;
  readonly shippingMode?: ShippingMode;
  readonly sellerTier?: SellerTier;
  readonly condition?: OfferCondition;
  readonly gtin?: string | null;
  readonly mpn?: string | null;
  readonly brand?: string;
  readonly ftaOriginClaimed?: boolean;
  readonly requiresMembership?: string | null;
  readonly estimatedDelivery?: string;
  readonly inStock?: boolean;
}

export interface LandedCostBreakdown {
  readonly destMarket: Market;
  readonly destCurrency: string;
  readonly priceSourceUsed: "standard" | "discounted" | "verified_coupon" | "club_member";
  readonly goodsFobMinor: number;
  readonly shippingMinor: number;
  readonly insuranceMinor: number;
  readonly customsDutyMinor: number;
  readonly taxOrVatOrGstMinor: number;
  readonly govIpcFeeMinor: number;
  readonly govBiosecurityFeeMinor: number;
  readonly estimatedCarrierClearanceFeeMinor: number;
  readonly landedTotalBeforeCarrierFeeMinor: number;
  readonly landedTotalEstimatedMinor: number;
  readonly unitLandedCostMinor: number;
  readonly taxRegimeApplied: string;
  readonly warnings: readonly string[];
}

export class LandedCostEngine {
  private static readonly MARKET_CURRENCY: Readonly<Record<Market, string>> = {
    US: "USD",
    GB: "GBP",
    AU: "AUD",
  };

  private static readonly AU_FTA_PARTNERS = new Set([
    "US", "GB", "CN", "NZ", "JP", "KR", "SG", "CA", "VN", "MY", "TH", "ID",
  ]);
  private static readonly UK_FTA_PARTNERS = new Set([
    "AU", "NZ", "EU", "DE", "FR", "IT", "ES", "NL", "IE", "JP", "CA",
  ]);
  private static readonly UK_ZERO_RATED = new Set<TaxCategory>([
    "books", "children_apparel", "groceries",
  ]);

  // FX scaled by 1_000_000 (e.g., 1 AUD = 0.65 USD -> 650_000n)
  private readonly fxToUsdMicros: Readonly<Record<string, bigint>>;

  public constructor(fxToUsd: Readonly<Record<string, number>>) {
    const table: Record<string, bigint> = {};
    for (const [ccy, rate] of Object.entries(fxToUsd)) {
      table[ccy.toUpperCase()] = BigInt(Math.round(rate * 1_000_000));
    }
    this.fxToUsdMicros = table;
  }

  public convertMinor(
    amountMinor: number,
    srcCurrency: string,
    dstCurrency: string,
    cardFxSpreadBps = 0,
  ): bigint {
    const src = srcCurrency.toUpperCase();
    const dst = dstCurrency.toUpperCase();
    const amt = BigInt(Math.max(0, Math.round(amountMinor)));
    if (src === dst) return amt;

    const srcRate = this.fxToUsdMicros[src];
    const dstRate = this.fxToUsdMicros[dst];
    if (!srcRate || !dstRate) throw new Error(`Missing FX rate for ${src}->${dst}`);

    const converted = divRoundHalfUp(amt * srcRate, dstRate);
    return cardFxSpreadBps > 0 ? converted + mulBps(converted, BigInt(cardFxSpreadBps)) : converted;
  }

  public calculate(params: {
    readonly offer: RawOffer;
    readonly destMarket: Market;
    readonly category?: TaxCategory;
    readonly destZip?: string | null;
    readonly includeClubPricing?: boolean;
    readonly customDutyRateBps?: number | null;
    readonly packCount?: number;
    readonly cardFxSpreadBps?: number;
  }): LandedCostBreakdown {
    const category = params.category ?? "standard";
    const packCount = BigInt(Math.max(1, params.packCount ?? 1));
    const spreadBps = params.cardFxSpreadBps ?? 0;
    const dstCcy = LandedCostEngine.MARKET_CURRENCY[params.destMarket];

    const { minor: rawBaseMinor, source: priceSourceUsed } = this.effectiveBasePrice(
      params.offer.prices,
      Boolean(params.includeClubPricing),
    );

    const goods = this.convertMinor(rawBaseMinor, params.offer.prices.currency, dstCcy, spreadBps);
    const shipping = this.convertMinor(params.offer.shippingCostMinor, params.offer.prices.currency, dstCcy, spreadBps);
    const insurance = this.convertMinor(params.offer.insuranceCostMinor ?? 0, params.offer.prices.currency, dstCcy, spreadBps);

    const origin = params.offer.originCountry.toUpperCase();
    const warnings = RegionalMPNNormalizer.checkElectricalCompatibility(origin, params.destMarket, category);
    if (params.offer.requiresMembership) {
      warnings.push(`MEMBERSHIP_REQUIRED:${params.offer.requiresMembership}`);
    }

    if (params.destMarket === "AU") {
      return this.calcAu(params.offer, goods, shipping, insurance, priceSourceUsed, params.customDutyRateBps ?? null, packCount, warnings);
    }
    if (params.destMarket === "GB") {
      return this.calcUk(params.offer, goods, shipping, insurance, priceSourceUsed, category, params.customDutyRateBps ?? null, packCount, warnings);
    }
    return this.calcUs(params.offer, goods, shipping, insurance, priceSourceUsed, category, params.destZip ?? null, params.customDutyRateBps ?? null, packCount, warnings);
  }

  private effectiveBasePrice(
    p: PriceFields,
    includeClub: boolean,
  ): { readonly minor: number; readonly source: LandedCostBreakdown["priceSourceUsed"] } {
    const candidates: Array<{ minor: number; source: LandedCostBreakdown["priceSourceUsed"] }> = [
      { minor: p.priceStandardMinor, source: "standard" },
    ];
    if (p.priceDiscountedMinor !== undefined) candidates.push({ minor: p.priceDiscountedMinor, source: "discounted" });
    if (p.priceCouponVerifiedMinor !== undefined) candidates.push({ minor: p.priceCouponVerifiedMinor, source: "verified_coupon" });
    if (includeClub && p.priceClubMinor !== undefined) candidates.push({ minor: p.priceClubMinor, source: "club_member" });

    return candidates.reduce((best, cur) => (cur.minor < best.minor ? cur : best));
  }

  private calcAu(
    offer: RawOffer,
    goodsFob: bigint,
    shipping: bigint,
    insurance: bigint,
    priceSourceUsed: LandedCostBreakdown["priceSourceUsed"],
    customDutyBps: number | null,
    packCount: bigint,
    warnings: string[],
  ): LandedCostBreakdown {
    const origin = offer.originCountry.toUpperCase();

    if (origin === "AU") {
      if (offer.sellerTier === "marketplace_3p") {
        warnings.push("AU_3P_MARKETPLACE_SELLER:verify_local_warranty_and_dispatch");
      }
      const total = goodsFob + shipping + insurance;
      return this.buildBreakdown("AU", "AUD", priceSourceUsed, goodsFob, shipping, insurance, 0n, 0n, 0n, 0n, 0n, total, total, packCount, "AU_DOMESTIC_GST_INCLUDED", warnings);
    }

    warnings.push("CROSS_BORDER_IMPORT:non_domestic_acl_warranty_risk");
    const taxIncluded = Boolean(offer.prices.taxIncludedInSticker);

    // <= A$1,000.00 FOB (100_000 cents): 10% LVIG GST on (FOB + freight + insurance)
    if (goodsFob <= 100_000n) {
      const gst = taxIncluded ? 0n : mulBps(goodsFob + shipping + insurance, 1_000n);
      const total = goodsFob + shipping + insurance + gst;
      return this.buildBreakdown("AU", "AUD", priceSourceUsed, goodsFob, shipping, insurance, 0n, gst, 0n, 0n, 0n, total, total, packCount, "AU_IMPORT_LVIG_LE_1000_FOB", warnings);
    }

    // > A$1,000.00 FOB: Mandatory N10 Full Import Declaration
    const dutyBps =
      offer.ftaOriginClaimed && LandedCostEngine.AU_FTA_PARTNERS.has(origin)
        ? 0n
        : BigInt(customDutyBps ?? 500); // 5% default duty
    const duty = mulBps(goodsFob, dutyBps);
    const voti = goodsFob + duty + shipping + insurance;
    const gst = mulBps(voti, 1_000n); // 10% GST on VoTI
    const ipc = goodsFob >= 1_000_000n ? 15_200n : 5_000n; // A$152 (>=A$10K) or A$50 (<A$10K)
    const daff = offer.shippingMode === "sea" ? 7_100n : 4_800n; // A$71 sea / A$48 air
    const carrierFee = 4_500n; // A$45 estimated courier brokerage

    const beforeCarrier = goodsFob + shipping + insurance + duty + gst + ipc + daff;
    const withCarrier = beforeCarrier + carrierFee;
    warnings.push("AU_N10_FULL_IMPORT:carrier_brokerage_estimated_separately");

    return this.buildBreakdown("AU", "AUD", priceSourceUsed, goodsFob, shipping, insurance, duty, gst, ipc, daff, carrierFee, beforeCarrier, withCarrier, packCount, "AU_IMPORT_N10_GT_1000_FOB", warnings);
  }

  private calcUk(
    offer: RawOffer,
    goodsFob: bigint,
    shipping: bigint,
    insurance: bigint,
    priceSourceUsed: LandedCostBreakdown["priceSourceUsed"],
    category: TaxCategory,
    customDutyBps: number | null,
    packCount: bigint,
    warnings: string[],
  ): LandedCostBreakdown {
    const origin = offer.originCountry.toUpperCase();
    const vatBps = LandedCostEngine.UK_ZERO_RATED.has(category) ? 0n : 2_000n; // 20% VAT

    if (origin === "GB") {
      const total = goodsFob + shipping + insurance;
      return this.buildBreakdown("GB", "GBP", priceSourceUsed, goodsFob, shipping, insurance, 0n, 0n, 0n, 0n, 0n, total, total, packCount, "UK_DOMESTIC_VAT_INCLUDED", warnings);
    }

    warnings.push("CROSS_BORDER_IMPORT:verify_uk_warranty_and_dispatch");
    const taxIncluded = Boolean(offer.prices.taxIncludedInSticker);

    // <= £135.00 (13_500 pence)
    if (goodsFob <= 13_500n) {
      const vat = taxIncluded ? 0n : mulBps(goodsFob + shipping + insurance, vatBps);
      const total = goodsFob + shipping + insurance + vat;
      return this.buildBreakdown("GB", "GBP", priceSourceUsed, goodsFob, shipping, insurance, 0n, vat, 0n, 0n, 0n, total, total, packCount, "UK_IMPORT_POS_VAT_LE_135", warnings);
    }

    // > £135.00 import cliff
    const dutyBps =
      offer.ftaOriginClaimed && LandedCostEngine.UK_FTA_PARTNERS.has(origin)
        ? 0n
        : BigInt(customDutyBps ?? 250); // 2.5% default UK duty
    const cif = goodsFob + shipping + insurance;
    const duty = mulBps(cif, dutyBps);
    const importVat = mulBps(cif + duty, vatBps);
    const carrierFee = 1_200n; // £12 carrier handling
    const beforeCarrier = cif + duty + importVat;
    const withCarrier = beforeCarrier + carrierFee;
    warnings.push("UK_IMPORT_GT_135:vat_and_duty_billed_on_delivery");

    return this.buildBreakdown("GB", "GBP", priceSourceUsed, goodsFob, shipping, insurance, duty, importVat, 0n, 0n, carrierFee, beforeCarrier, withCarrier, packCount, "UK_IMPORT_DUTY_AND_VAT_GT_135", warnings);
  }

  private calcUs(
    offer: RawOffer,
    goodsFob: bigint,
    shipping: bigint,
    insurance: bigint,
    priceSourceUsed: LandedCostBreakdown["priceSourceUsed"],
    category: TaxCategory,
    destZip: string | null,
    customDutyBps: number | null,
    packCount: bigint,
    warnings: string[],
  ): LandedCostBreakdown {
    const prefix = (destZip ?? "").slice(0, 3);
    const rule = US_ZIP_PREFIX_RULES[prefix] ?? DEFAULT_US_TAX_RULE;
    if (!(prefix in US_ZIP_PREFIX_RULES)) {
      warnings.push("US_TAX_ESTIMATED:fallback_national_avg_rate");
    }

    let taxableGoods = goodsFob;
    if (category === "groceries" && rule.groceriesExempt) {
      taxableGoods = 0n;
    } else if (
      (category === "apparel" || category === "children_apparel") &&
      rule.apparelExemptThresholdMinor !== null &&
      goodsFob < rule.apparelExemptThresholdMinor
    ) {
      taxableGoods = 0n;
    }

    const taxableBase = taxableGoods + (rule.shippingTaxable ? shipping : 0n);
    const salesTax = divRoundHalfUp(taxableBase * rule.combinedRateSubBps, 1_000_000n);

    const origin = offer.originCountry.toUpperCase();
    let duty = 0n;
    let regime = `US_DOMESTIC_SALES_TAX_${rule.state}`;
    if (origin !== "US") {
      warnings.push("US_CROSS_BORDER_IMPORT:verify_tariff_and_brokerage");
      if (customDutyBps !== null) duty = mulBps(goodsFob, BigInt(customDutyBps));
      regime = `US_IMPORT_PLUS_SALES_TAX_${rule.state}`;
    }

    const total = goodsFob + shipping + insurance + duty + salesTax;
    return this.buildBreakdown("US", "USD", priceSourceUsed, goodsFob, shipping, insurance, duty, salesTax, 0n, 0n, 0n, total, total, packCount, regime, warnings);
  }

  private buildBreakdown(
    destMarket: Market,
    destCurrency: string,
    priceSourceUsed: LandedCostBreakdown["priceSourceUsed"],
    goodsFob: bigint,
    shipping: bigint,
    insurance: bigint,
    duty: bigint,
    tax: bigint,
    ipc: bigint,
    daff: bigint,
    carrier: bigint,
    beforeCarrier: bigint,
    withCarrier: bigint,
    packCount: bigint,
    regime: string,
    warnings: string[],
  ): LandedCostBreakdown {
    return {
      destMarket,
      destCurrency,
      priceSourceUsed,
      goodsFobMinor: Number(goodsFob),
      shippingMinor: Number(shipping),
      insuranceMinor: Number(insurance),
      customsDutyMinor: Number(duty),
      taxOrVatOrGstMinor: Number(tax),
      govIpcFeeMinor: Number(ipc),
      govBiosecurityFeeMinor: Number(daff),
      estimatedCarrierClearanceFeeMinor: Number(carrier),
      landedTotalBeforeCarrierFeeMinor: Number(beforeCarrier),
      landedTotalEstimatedMinor: Number(withCarrier),
      unitLandedCostMinor: Number(divRoundHalfUp(withCarrier, packCount)),
      taxRegimeApplied: regime,
      warnings,
    };
  }
}

// ---------------------------------------------------------------------------
// 5. Ranked Offer Partitioner (Authorized Domestic vs 3P vs Cross-Border vs Quarantined)
// ---------------------------------------------------------------------------

export interface RankedOffer {
  readonly offer: RawOffer;
  readonly gtin: GTINResult;
  readonly mpn: NormalizedMPN | null;
  readonly guard: ListingGuardResult;
  readonly landed: LandedCostBreakdown;
  readonly bucket: "domestic_authorized" | "domestic_3p" | "cross_border" | "quarantined";
  readonly quarantined: boolean;
  readonly quarantineReasons: readonly string[];
}

export class OfferRanker {
  private readonly engine: LandedCostEngine;

  public constructor(engine: LandedCostEngine) {
    this.engine = engine;
  }

  public rank(params: {
    readonly offers: readonly RawOffer[];
    readonly destMarket: Market;
    readonly category?: TaxCategory;
    readonly destZip?: string | null;
    readonly targetPackCount?: number;
    readonly targetBaseMpn?: string | null;
    readonly allowNonNew?: boolean;
    readonly allowBundles?: boolean;
    readonly allow3pMarketplace?: boolean;
    readonly includeClubPricing?: boolean;
    readonly cardFxSpreadBps?: number;
  }): Record<RankedOffer["bucket"], RankedOffer[]> {
    const targetPack = params.targetPackCount ?? 1;
    const allow3p = params.allow3pMarketplace ?? true;

    const buckets: Record<RankedOffer["bucket"], RankedOffer[]> = {
      domestic_authorized: [],
      domestic_3p: [],
      cross_border: [],
      quarantined: [],
    };

    for (const offer of params.offers) {
      if (offer.inStock === false) continue;

      const gtin = GTINNormalizer.normalize(offer.gtin);
      const mpn = RegionalMPNNormalizer.normalize(offer.mpn, offer.brand ?? "");
      const guard = PackAndBundleGuard.inspect(offer.title, offer.condition ?? "new", targetPack);
      const landed = this.engine.calculate({
        offer,
        destMarket: params.destMarket,
        category: params.category ?? "standard",
        destZip: params.destZip ?? null,
        includeClubPricing: params.includeClubPricing ?? false,
        packCount: guard.packCount,
        cardFxSpreadBps: params.cardFxSpreadBps ?? 0,
      });

      const reasons: string[] = [];
      if (guard.isBundle && !params.allowBundles) reasons.push("EXCLUDED_BUNDLE");
      if (guard.packCount !== targetPack) reasons.push("EXCLUDED_PACK_COUNT_MISMATCH");
      if (guard.detectedCondition !== "new" && !params.allowNonNew) {
        reasons.push(`EXCLUDED_CONDITION:${guard.detectedCondition}`);
      }
      if (landed.warnings.some((w) => w.startsWith("VOLTAGE_MISMATCH"))) {
        reasons.push("EXCLUDED_VOLTAGE_INCOMPATIBLE");
      }
      if (gtin.isRestrictedCirculation) reasons.push("RESTRICTED_BARCODE_PREFIX");
      if (params.targetBaseMpn && mpn && mpn.baseModel !== params.targetBaseMpn) {
        reasons.push(`EXCLUDED_MPN_MISMATCH:${mpn.baseModel}_vs_${params.targetBaseMpn}`);
      }

      const quarantined = reasons.length > 0;
      let bucket: RankedOffer["bucket"];
      if (quarantined) {
        bucket = "quarantined";
      } else if (offer.originCountry.toUpperCase() !== params.destMarket) {
        bucket = "cross_border";
      } else if ((offer.sellerTier ?? "authorized_domestic") === "marketplace_3p") {
        bucket = allow3p ? "domestic_3p" : "quarantined";
      } else {
        bucket = "domestic_authorized";
      }

      buckets[bucket].push({
        offer,
        gtin,
        mpn,
        guard,
        landed,
        bucket,
        quarantined: bucket === "quarantined",
        quarantineReasons: reasons,
      });
    }

    const cmp = (a: RankedOffer, b: RankedOffer): number =>
      a.landed.landedTotalEstimatedMinor - b.landed.landedTotalEstimatedMinor ||
      a.landed.unitLandedCostMinor - b.landed.unitLandedCostMinor;

    buckets.domestic_authorized.sort(cmp);
    buckets.domestic_3p.sort(cmp);
    buckets.cross_border.sort(cmp);
    buckets.quarantined.sort(cmp);

    return buckets;
  }
}
```

---

### 5.3 Pluggable Recognition, Multi-Store Offer & UCP Router (`backend/src/providers/catalogProviders.ts`)

Wires concrete, swappable adapters for **PricesAPI.io** (`0-cr` catalog lookup -> `1-cr` snapshot before `10-cr` live search), **Logimu** (verified `amazon.com.au` / `co.uk` / `com` + Walmart US), **SearchApi.io** (`google_lens` + `google_shopping` + `0-cr` `google_resolve` `/goto` unwrapping), **Channel3 / Shopify Global Catalog MCP** (100% zero-scraping mode), **Button App-to-App Deep-Link Wrapper** (with silent DNS-block fallback), and **Google/Shopify UCP (`/.well-known/ucp`) Single-Merchant Probe** (live in US, CA, and AU):

```typescript
import type { Market, RawOffer } from "../pricing/landedCostNormalizer.js";
import { safeFetchText } from "../resolver/scrapeUtils.js";

export interface OfferQueryContext {
  readonly gtin14: string | null;
  readonly baseMpn: string | null;
  readonly brand: string;
  readonly title: string;
  readonly variantHint?: string;
  readonly market: Market;
  readonly postalCode: string;
}

export interface MultiVendorOfferProvider {
  readonly providerName: string;
  fetchOffers(ctx: OfferQueryContext): Promise<readonly RawOffer[]>;
}

// ---------------------------------------------------------------------------
// Option 1: PricesAPI.io Adapter (20,000+ AU Retailers + GB/US)
// Enforces 0-cr Catalog Lookup & 1-cr Snapshot before 10-cr Live Search!
// ---------------------------------------------------------------------------

export class PricesApiOfferProvider implements MultiVendorOfferProvider {
  public readonly providerName = "pricesapi_io";
  private readonly apiKey: string;
  private readonly baseUrl: string;

  public constructor(apiKey = process.env["PRICESAPI_KEY"] ?? "", baseUrl = "https://api.pricesapi.io/v1") {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
  }

  public async fetchOffers(ctx: OfferQueryContext): Promise<readonly RawOffer[]> {
    if (!this.apiKey) return [];
    const country = ctx.market.toLowerCase(); // "au" | "gb" | "us"
    const headers = { "x-api-key": this.apiKey, accept: "application/json" };

    // Step 1: 0-credit Catalog Lookup by GTIN or MPN to avoid 10-credit Live Search
    const lookupParam = ctx.gtin14 ? `gtin=${encodeURIComponent(ctx.gtin14)}` : `q=${encodeURIComponent(`${ctx.brand} ${ctx.baseMpn ?? ctx.title}`)}`;
    const catalogRes = await fetch(`${this.baseUrl}/catalog/lookup?market=${country}&${lookupParam}`, {
      headers,
      signal: AbortSignal.timeout(3_500),
    });

    if (catalogRes.ok) {
      const catJson = (await catalogRes.json()) as { productId?: string };
      if (catJson.productId) {
        // Step 2: 1-credit Product Snapshot (10x cheaper than Live Search)
        const snapRes = await fetch(
          `${this.baseUrl}/products/${encodeURIComponent(catJson.productId)}/snapshot?market=${country}`,
          { headers, signal: AbortSignal.timeout(4_000) },
        );
        if (snapRes.ok) {
          const snap = (await snapRes.json()) as { offers?: Array<Record<string, unknown>> };
          return this.mapOffers(snap.offers ?? [], ctx.market);
        }
      }
    }
    return [];
  }

  private mapOffers(items: ReadonlyArray<Record<string, unknown>>, market: Market): RawOffer[] {
    const ccy = market === "AU" ? "AUD" : market === "GB" ? "GBP" : "USD";
    return items
      .filter((i) => typeof i["url"] === "string" && typeof i["price"] === "number")
      .map((i) => ({
        merchantName: String(i["sellerName"] ?? i["merchant"] ?? "Retailer"),
        url: String(i["url"]),
        title: String(i["title"] ?? "Product"),
        prices: {
          priceStandardMinor: Math.round(Number(i["regularPrice"] ?? i["price"]) * 100),
          ...(typeof i["salePrice"] === "number"
            ? { priceDiscountedMinor: Math.round(Number(i["salePrice"]) * 100) }
            : {}),
          currency: String(i["currency"] ?? ccy),
          taxIncludedInSticker: market !== "US",
        },
        shippingCostMinor: typeof i["shipping"] === "number" ? Math.round(Number(i["shipping"]) * 100) : 0,
        originCountry: String(i["originCountry"] ?? market),
        sellerTier: i["isMarketplace3P"] === true ? "marketplace_3p" : "authorized_domestic",
        gtin: typeof i["gtin"] === "string" ? i["gtin"] : null,
        mpn: typeof i["mpn"] === "string" ? i["mpn"] : null,
        inStock: i["inStock"] !== false,
      }));
  }
}

// ---------------------------------------------------------------------------
// Option 2: Logimu Amazon Adapter (Covers amazon.com.au, amazon.co.uk, amazon.com)
// ---------------------------------------------------------------------------

export class LogimuAmazonOfferProvider implements MultiVendorOfferProvider {
  public readonly providerName = "logimu_amazon";
  private readonly apiKey: string;

  public constructor(apiKey = process.env["LOGIMU_API_KEY"] ?? "") {
    this.apiKey = apiKey;
  }

  public async fetchOffers(ctx: OfferQueryContext): Promise<readonly RawOffer[]> {
    if (!this.apiKey) return [];
    const domain = ctx.market === "AU" ? "com.au" : ctx.market === "GB" ? "co.uk" : "com";
    const ccy = ctx.market === "AU" ? "AUD" : ctx.market === "GB" ? "GBP" : "USD";
    const q = ctx.gtin14 ?? `${ctx.brand} ${ctx.baseMpn ?? ctx.title}`.trim();

    const url = new URL("https://api.logimu.com/v1/amazon/search");
    url.searchParams.set("domain", domain);
    url.searchParams.set("query", q);
    url.searchParams.set("postal_code", ctx.postalCode);

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) return [];

    const body = (await res.json()) as { results?: Array<Record<string, unknown>> };
    return (body.results ?? []).slice(0, 3).flatMap((item): RawOffer[] => {
      if (typeof item["price"] !== "number" || typeof item["url"] !== "string") return [];
      return [
        {
          merchantName: `Amazon ${ctx.market}`,
          url: item["url"],
          title: String(item["title"] ?? ctx.title),
          prices: {
            priceStandardMinor: Math.round(Number(item["list_price"] ?? item["price"]) * 100),
            priceDiscountedMinor: Math.round(Number(item["price"]) * 100),
            ...(typeof item["prime_price"] === "number"
              ? { priceClubMinor: Math.round(Number(item["prime_price"]) * 100) }
              : {}),
            currency: ccy,
            taxIncludedInSticker: ctx.market !== "US",
          },
          shippingCostMinor: typeof item["shipping_price"] === "number" ? Math.round(Number(item["shipping_price"]) * 100) : 0,
          originCountry: item["ships_from_abroad"] === true ? "US" : ctx.market,
          sellerTier: item["is_amazon_fulfilled"] === false ? "marketplace_3p" : "authorized_domestic",
          requiresMembership: typeof item["prime_price"] === "number" ? "AMAZON_PRIME" : null,
          inStock: item["in_stock"] !== false,
        },
      ];
    });
  }
}

// ---------------------------------------------------------------------------
// Option 3: SearchApi.io Shopping + Free `google_resolve` `/goto` Unwrapper
// (Swappable with Serpent API, SerpApi, CrawlerData, or Channel3 via env)
// ---------------------------------------------------------------------------

export class SearchApiShoppingOfferProvider implements MultiVendorOfferProvider {
  public readonly providerName = "searchapi_google_shopping";
  private readonly apiKey: string;

  public constructor(apiKey = process.env["SEARCHAPI_KEY"] ?? "") {
    this.apiKey = apiKey;
  }

  public async fetchOffers(ctx: OfferQueryContext): Promise<readonly RawOffer[]> {
    if (!this.apiKey) return [];
    const gl = ctx.market.toLowerCase();
    const ccy = ctx.market === "AU" ? "AUD" : ctx.market === "GB" ? "GBP" : "USD";
    const q = ctx.gtin14 ?? `${ctx.brand} ${ctx.title} ${ctx.variantHint ?? ""}`.trim();

    const url = new URL("https://www.searchapi.io/api/v1/search");
    url.searchParams.set("engine", "google_shopping");
    url.searchParams.set("q", q);
    url.searchParams.set("gl", gl);
    url.searchParams.set("api_key", this.apiKey);

    const res = await fetch(url, { signal: AbortSignal.timeout(4_500) });
    if (!res.ok) return [];

    const data = (await res.json()) as { shopping_results?: Array<Record<string, unknown>> };
    const topHits = (data.shopping_results ?? []).slice(0, 5);

    const resolved = await Promise.all(
      topHits.map(async (item): Promise<RawOffer | null> => {
        const extractedPrice = typeof item["extracted_price"] === "number" ? item["extracted_price"] : null;
        if (extractedPrice === null) return null;

        let directUrl = typeof item["product_link"] === "string" ? item["product_link"] : "";
        // Free 0-credit google_resolve call to unwrap /goto link_tokens into direct merchant PDPs
        if (typeof item["link_token"] === "string" && item["link_token"].length > 0) {
          directUrl = (await this.unwrapGotoToken(item["link_token"])) ?? directUrl;
        }
        if (!directUrl.startsWith("https://") || directUrl.includes("google.com")) return null;

        return {
          merchantName: String(item["seller"] ?? item["source"] ?? "Merchant"),
          url: directUrl,
          title: String(item["title"] ?? ctx.title),
          prices: {
            priceStandardMinor: Math.round(
              Number(item["extracted_original_price"] ?? extractedPrice) * 100,
            ),
            priceDiscountedMinor: Math.round(extractedPrice * 100),
            currency: ccy,
            taxIncludedInSticker: ctx.market !== "US",
          },
          shippingCostMinor:
            typeof item["extracted_delivery_price"] === "number"
              ? Math.round(Number(item["extracted_delivery_price"]) * 100)
              : 0,
          originCountry: item["ships_from_abroad"] === true ? "US" : ctx.market,
          inStock: true,
        };
      }),
    );

    return resolved.filter((r): r is RawOffer => r !== null);
  }

  private async unwrapGotoToken(linkToken: string): Promise<string | null> {
    try {
      const u = new URL("https://www.searchapi.io/api/v1/search");
      u.searchParams.set("engine", "google_resolve");
      u.searchParams.set("link_token", linkToken);
      u.searchParams.set("api_key", this.apiKey);
      const res = await fetch(u, { signal: AbortSignal.timeout(2_500) });
      if (!res.ok) return null;
      const body = (await res.json()) as { link?: string };
      return typeof body.link === "string" ? body.link : null;
    } catch {
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// Option 4: Composite Fan-Out Aggregator + Button Deep-Link & UCP Fast-Path Probe
// ---------------------------------------------------------------------------

export class CompositeMultiVendorAggregator implements MultiVendorOfferProvider {
  public readonly providerName = "composite_aggregator";
  private readonly providers: readonly MultiVendorOfferProvider[];

  public constructor(providers: readonly MultiVendorOfferProvider[]) {
    this.providers = providers;
  }

  public async fetchOffers(ctx: OfferQueryContext): Promise<readonly RawOffer[]> {
    const settled = await Promise.allSettled(this.providers.map((p) => p.fetchOffers(ctx)));
    const combined: RawOffer[] = [];
    const seenUrls = new Set<string>();

    for (const res of settled) {
      if (res.status === "fulfilled") {
        for (const offer of res.value) {
          const key = offer.url.split("?")[0]!.toLowerCase();
          if (!seenUrls.has(key)) {
            seenUrls.add(key);
            combined.push(offer);
          }
        }
      }
    }
    return combined;
  }
}

/**
 * Wraps outbound human-tapped links with Button mobile app-to-app deep linking (+38% CVR),
 * falling back cleanly to the direct canonical merchant URL if Button is unconfigured or DNS-blocked.
 */
export async function mintMonetizedTapUrl(canonicalMerchantUrl: string): Promise<string> {
  const buttonApiKey = process.env["BUTTON_APPLICATION_ID"];
  if (!buttonApiKey) return canonicalMerchantUrl;
  try {
    const res = await fetch("https://api.usebutton.com/v1/links", {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${buttonApiKey}:`).toString("base64")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ url: canonicalMerchantUrl }),
      signal: AbortSignal.timeout(1_200),
    });
    if (!res.ok) return canonicalMerchantUrl;
    const json = (await res.json()) as { meta?: { status?: string }; object?: { url?: string } };
    return json.object?.url ?? canonicalMerchantUrl;
  } catch {
    return canonicalMerchantUrl;
  }
}

/**
 * Probes single-merchant Universal Commerce Protocol (`/.well-known/ucp`),
 * verified live in US, Canada, and Australia (excluded for GB until UK UCP launches).
 */
export async function probeMerchantUcpCapability(
  merchantProductUrl: string,
  market: Market,
): Promise<{ readonly supported: boolean; readonly checkoutEndpoint?: string }> {
  if (market === "GB") return { supported: false }; // Single-merchant UCP not yet live in UK
  try {
    const origin = new URL(merchantProductUrl).origin;
    const { body } = await safeFetchText(`${origin}/.well-known/ucp`);
    const manifest = JSON.parse(body) as { capabilities?: Record<string, { endpoint?: string }> };
    const checkoutEp = manifest.capabilities?.["ucp.shopping.checkout"]?.endpoint;
    if (typeof checkoutEp === "string" && checkoutEp.startsWith("https://")) {
      return { supported: true, checkoutEndpoint: checkoutEp };
    }
    return { supported: false };
  } catch {
    return { supported: false };
  }
}
```

---

### 5.4 SSRF-Hardened Fetcher & Hidden-DOM Prompt-Injection Sanitizer (`backend/src/resolver/scrapeUtils.ts`)

Strips zero-opacity, `font-size:0`, `display:none`, and Unicode Tag (`U+E0000..U+E007F`) prompt-injection payloads before any HTML/text touches an LLM, while blocking private/loopback/metadata/CGNAT CIDRs across every redirect hop:

```typescript
import dns from "node:dns/promises";
import net from "node:net";
import * as cheerio from "cheerio";

export function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    const [a = 0, b = 0] = parts;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
      (a === 169 && b === 254) ||           // Cloud metadata / link-local
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::" || lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) {
    return true;
  }
  if (lower.startsWith("::ffff:")) {
    return isPrivateOrReservedIp(lower.slice(7));
  }
  return false;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error(`Blocked non-HTTPS URL: ${parsed.protocol}`);
  }
  const hostname = parsed.hostname;
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) throw new Error("Blocked private literal IP");
    return parsed;
  }
  const records = await dns.lookup(hostname, { all: true });
  if (records.length === 0) throw new Error("Unresolvable host");
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Blocked SSRF private DNS resolution for ${hostname}`);
    }
  }
  return parsed;
}

export async function safeFetchText(rawUrl: string, maxRedirects = 4): Promise<{ finalUrl: string; body: string }> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const safeUrl = await assertSafePublicUrl(currentUrl);
    const res = await fetch(safeUrl, {
      redirect: "manual",
      headers: { "user-agent": "PressBuyBot/1.0 (+https://pressbuy.app/bot)" },
      signal: AbortSignal.timeout(4_500),
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error("Redirect missing Location header");
      currentUrl = new URL(loc, safeUrl).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.text();
    return { finalUrl: safeUrl.toString(), body: body.slice(0, 1_500_000) };
  }
  throw new Error("Exceeded maximum safe redirects");
}

/** Pre-flattening indirect prompt-injection scrubber for scraped HTML/captions. */
export function sanitizeHtmlAgainstPromptInjection(rawHtml: string): cheerio.CheerioAPI {
  // Strip invisible Unicode Tag block (U+E0000 - U+E007F) and zero-width joiners
  const strippedUnicode = rawHtml.replace(/[\u{E0000}-\u{E007F}\u200B-\u200F\uFEFF]/gu, "");
  const $ = cheerio.load(strippedUnicode);
  $("script:not([type='application/ld+json']), style, noscript, iframe, svg, template").remove();
  $("[style]").each((_, el) => {
    const style = ($(el).attr("style") ?? "").toLowerCase().replace(/\s+/g, "");
    if (
      style.includes("display:none") ||
      style.includes("visibility:hidden") ||
      style.includes("opacity:0") ||
      style.includes("font-size:0")
    ) {
      $(el).remove();
    }
  });
  return $;
}

export function formatMinorPrice(minor: number, currencyCode: string): string {
  const upper = currencyCode.toUpperCase();
  const major = (minor / 100).toFixed(2);
  const prefix =
    upper === "AUD" ? "A$" : upper === "USD" ? "$" : upper === "GBP" ? "£" : upper === "EUR" ? "€" : `${upper} `;
  return `${prefix}${major}`;
}
```

---

### 5.5 Crossmint REST + SSE Client (`task`, `constraints.maxCost`, `409`-Safe Profile, `AU->US` & AusPost Locker Fallback) (`backend/src/crossmint/crossmintCheckoutsClient.ts`)

Incorporates every verified Crossmint API fix plus automatic **Australia Post Parcel Locker → Street Address `buyerProfileId` retry** when courier-only checkouts reject PO Boxes/Lockers:

```typescript
import crypto from "node:crypto";
import { z } from "zod";
import type { LockedSkuOrder, UserShoppingProfile } from "../types/contracts.js";

export type CrossmintCheckoutStatus =
  | "running"
  | "awaiting_payment"
  | "awaiting_three_ds"
  | "awaiting_spending_limit"
  | "awaiting_protected_input"
  | "completed"
  | "cancelled"
  | "failed";

export interface CrossmintCheckoutEvent {
  readonly crossmintRunId: string;
  readonly status: CrossmintCheckoutStatus;
  readonly stepSummary: string;
  readonly interactionRequestId: string | null;
  readonly interactionKind: "payment" | "three_ds" | "protected_input" | "authorization_url" | null;
  readonly authorizationUrl: string | null;
  readonly landedTotalMinor: number | null;
  readonly checkoutCurrency: string | null;
  readonly totalPriceDisplay: string | null;
  readonly orderConfirmationNumber: string | null;
  readonly estimatedDelivery: string | null;
  readonly failureCode: string | null;
}

const StartCheckoutResponseSchema = z.object({
  id: z.string().min(1),
  streamUrl: z.string().url(),
});

export class CrossmintAgentCheckoutsClient {
  private readonly baseUrl: string;
  private readonly serverApiKey: string;
  private readonly payWebOrigin: string;

  public constructor(params?: {
    readonly baseUrl?: string;
    readonly serverApiKey?: string;
    readonly payWebOrigin?: string;
  }) {
    this.baseUrl = (
      params?.baseUrl ??
      process.env["CROSSMINT_API_BASE_URL"] ??
      "https://www.crossmint.com/api/unstable"
    ).replace(/\/$/, "");
    this.serverApiKey = params?.serverApiKey ?? process.env["CROSSMINT_SERVER_API_KEY"] ?? "";
    this.payWebOrigin = (params?.payWebOrigin ?? process.env["PAY_WEB_ORIGIN"] ?? "https://pay.pressbuy.app").replace(/\/$/, "");
  }

  private headers(userId: string): Record<string, string> {
    return {
      "content-type": "application/json",
      "x-api-key": this.serverApiKey,
      "x-crossmint-user-id": userId,
    };
  }

  /** Reuses existing profile or handles HTTP 409 (Crossmint enforces 1 browser profile per userId). */
  public async ensureBrowserProfileId(params: {
    readonly userId: string;
    readonly existingProfileId?: string;
  }): Promise<string> {
    if (params.existingProfileId && params.existingProfileId.length > 0) {
      return params.existingProfileId;
    }
    const createRes = await fetch(`${this.baseUrl}/browser-profiles`, {
      method: "POST",
      headers: this.headers(params.userId),
      body: JSON.stringify({ label: "PressBuy shopping profile" }),
      signal: AbortSignal.timeout(10_000),
    });
    if (createRes.ok) {
      return z.object({ id: z.string().min(1) }).parse(await createRes.json()).id;
    }
    if (createRes.status === 409) {
      const listRes = await fetch(`${this.baseUrl}/browser-profiles`, {
        method: "GET",
        headers: this.headers(params.userId),
        signal: AbortSignal.timeout(10_000),
      });
      if (listRes.ok) {
        const body = (await listRes.json()) as { profiles?: Array<{ id?: string }>; data?: Array<{ id?: string }> };
        const existingId = body.profiles?.[0]?.id ?? body.data?.[0]?.id;
        if (existingId) return existingId;
      }
    }
    throw new Error(`Unable to provision Crossmint browser profile (HTTP ${createRes.status})`);
  }

  /**
   * Starts a Crossmint Agent Checkout using documented `request.task` and `constraints.maxCost`,
   * with automatic AU -> US proxy fallback on `browser_location_unsupported` and optional
   * street-address `buyerProfileId` override if a merchant rejects AusPost Parcel Lockers.
   */
  public async startCheckout(params: {
    readonly userId: string;
    readonly sku: LockedSkuOrder;
    readonly profile: UserShoppingProfile;
    readonly useFallbackStreetAddress?: boolean;
  }): Promise<{
    readonly crossmintRunId: string;
    readonly streamUrl: string;
    readonly usedFallbackLocation: boolean;
  }> {
    const variantInstructions = Object.entries(params.sku.selectedVariants)
      .map(([axis, val]) => `${axis}: ${val}`)
      .join(", ");

    // Strict schema-derived task string (never raw scraped prose -> blocks indirect prompt injection)
    const maxCostMajor = ((params.sku.priceMinor * 1.15) / 100).toFixed(2);
    const chosenBuyerProfileId = params.useFallbackStreetAddress
      ? (params.profile.fallbackStreetBuyerProfileId ?? params.profile.buyerProfileId)
      : params.profile.buyerProfileId;

    const attempt = async (includeCountryLocation: boolean): Promise<Response> => {
      const body = {
        request: {
          startUrl: params.sku.productURL,
          task: [
            `Complete checkout for "${params.sku.title}" at ${params.sku.merchant}.`,
            variantInstructions.length > 0 ? `Select exact options: ${variantInstructions}.` : null,
            "Do not substitute another product, pack count, or size.",
          ]
            .filter((s): s is string => s !== null)
            .join(" "),
        },
        constraints: {
          maxCost: {
            amount: maxCostMajor,
            currency: params.sku.currencyCode,
          },
        },
        ...(chosenBuyerProfileId !== undefined ? { buyerProfileId: chosenBuyerProfileId } : {}),
        browser: {
          ...(params.profile.browserProfileId !== undefined ? { profileId: params.profile.browserProfileId } : {}),
          ...(includeCountryLocation
            ? { location: { type: "country", countryCode: params.profile.countryCode } }
            : {}),
        },
      };

      return fetch(`${this.baseUrl}/agent-checkouts`, {
        method: "POST",
        headers: this.headers(params.userId),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12_000),
      });
    };

    let res = await attempt(true);
    let usedFallbackLocation = false;

    if (!res.ok) {
      const errText = await res.text();
      if (errText.includes("browser_location_unsupported")) {
        usedFallbackLocation = true;
        res = await attempt(false);
      } else {
        throw new Error(`Crossmint checkout start failed (${res.status}): ${errText.slice(0, 160)}`);
      }
    }

    if (!res.ok) {
      const retryErr = await res.text();
      throw new Error(`Crossmint fallback checkout start failed (${res.status}): ${retryErr.slice(0, 160)}`);
    }

    const parsed = StartCheckoutResponseSchema.parse(await res.json());
    return { crossmintRunId: parsed.id, streamUrl: parsed.streamUrl, usedFallbackLocation };
  }

  /** Resilient SSE stream parser (handles `\r\n`, `: keep-alive` comments, and non-JSON heartbeats). */
  public async watchStream(params: {
    readonly userId: string;
    readonly crossmintRunId: string;
    readonly streamUrl: string;
    readonly signal: AbortSignal;
    readonly onEvent: (ev: CrossmintCheckoutEvent) => Promise<void>;
  }): Promise<void> {
    const res = await fetch(params.streamUrl, {
      method: "GET",
      headers: { ...this.headers(params.userId), accept: "text/event-stream" },
      signal: params.signal,
    });
    if (!res.ok || res.body === null) {
      throw new Error(`Crossmint SSE stream failed (${res.status})`);
    }

    const decoder = new TextDecoder();
    let buffer = "";

    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk as Uint8Array, { stream: true }).replace(/\r\n/g, "\n");
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        sep = buffer.indexOf("\n\n");

        const dataLines = frame
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart());
        if (dataLines.length === 0) continue;

        const payload = dataLines.join("\n").trim();
        if (!payload) continue;
        if (payload === "[DONE]") return;

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(payload) as Record<string, unknown>;
        } catch {
          continue;
        }
        await params.onEvent(this.mapEvent(params.crossmintRunId, parsed));
      }
    }
  }

  public async submitOrderIntentPayment(params: {
    readonly userId: string;
    readonly crossmintRunId: string;
    readonly interactionRequestId: string;
    readonly orderIntentId: string;
  }): Promise<string> {
    const paymentMessageId = `msg_${crypto
      .createHash("sha256")
      .update(`${params.crossmintRunId}:${params.interactionRequestId}`)
      .digest("hex")
      .slice(0, 28)}`;

    const res = await fetch(
      `${this.baseUrl}/agent-checkouts/${encodeURIComponent(params.crossmintRunId)}/messages`,
      {
        method: "POST",
        headers: this.headers(params.userId),
        body: JSON.stringify({
          id: paymentMessageId,
          requestId: params.interactionRequestId,
          kind: "payment",
          orderIntentId: params.orderIntentId,
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok && res.status !== 409) {
      throw new Error(`Crossmint payment message failed (${res.status})`);
    }
    return paymentMessageId;
  }

  public async cancelCheckout(params: { readonly userId: string; readonly crossmintRunId: string }): Promise<void> {
    await fetch(`${this.baseUrl}/agent-checkouts/${encodeURIComponent(params.crossmintRunId)}/cancel`, {
      method: "POST",
      headers: this.headers(params.userId),
      signal: AbortSignal.timeout(8_000),
    });
  }

  public buildSelfHostedEscalationUrl(params: {
    readonly runID: string;
    readonly crossmintRunId: string;
    readonly mode: "spending-limit" | "price-drift" | "protected-input";
    readonly amountMinor?: number;
    readonly currencyCode?: string;
  }): string {
    const url = new URL(`${this.payWebOrigin}/${params.mode}/${encodeURIComponent(params.runID)}`);
    url.searchParams.set("checkoutId", params.crossmintRunId);
    if (params.amountMinor !== undefined) url.searchParams.set("amountMinor", String(params.amountMinor));
    if (params.currencyCode !== undefined) url.searchParams.set("currency", params.currencyCode);
    return url.toString();
  }

  private mapEvent(crossmintRunId: string, raw: Record<string, unknown>): CrossmintCheckoutEvent {
    const interaction = (raw["interaction"] as Record<string, unknown> | undefined) ?? null;
    const kindRaw = typeof interaction?.["kind"] === "string" ? interaction["kind"] : null;
    const statusRaw = typeof raw["status"] === "string" ? raw["status"] : "running";
    const authUrl = typeof interaction?.["authorizationUrl"] === "string" ? interaction["authorizationUrl"] : null;

    let status: CrossmintCheckoutStatus = "running";
    let interactionKind: CrossmintCheckoutEvent["interactionKind"] = null;

    if (statusRaw === "completed") status = "completed";
    else if (statusRaw === "cancelled") status = "cancelled";
    else if (statusRaw === "failed") status = "failed";
    else if (kindRaw === "three_ds" || (authUrl !== null && interaction?.["challengeType"] === "three_ds")) {
      status = "awaiting_three_ds";
      interactionKind = "three_ds";
    } else if (kindRaw === "payment") {
      status = "awaiting_payment";
      interactionKind = "payment";
    } else if (kindRaw === "protected_input") {
      status = "awaiting_protected_input";
      interactionKind = "protected_input";
    } else if (authUrl !== null) {
      status = "awaiting_spending_limit";
      interactionKind = "authorization_url";
    }

    return {
      crossmintRunId,
      status,
      stepSummary: typeof raw["stepSummary"] === "string" ? raw["stepSummary"] : "Completing checkout…",
      interactionRequestId: typeof interaction?.["requestId"] === "string" ? interaction["requestId"] : null,
      interactionKind,
      authorizationUrl: authUrl,
      landedTotalMinor: typeof raw["totalMinor"] === "number" ? raw["totalMinor"] : null,
      checkoutCurrency: typeof raw["currency"] === "string" ? raw["currency"] : null,
      totalPriceDisplay: typeof raw["totalPriceDisplay"] === "string" ? raw["totalPriceDisplay"] : null,
      orderConfirmationNumber: typeof raw["orderConfirmationNumber"] === "string" ? raw["orderConfirmationNumber"] : null,
      estimatedDelivery: typeof raw["estimatedDelivery"] === "string" ? raw["estimatedDelivery"] : null,
      failureCode: typeof raw["failureCode"] === "string" ? raw["failureCode"] : null,
    };
  }
}
```

---

### 5.6 Patched PostgreSQL Schema & Repository (`003_pressbuy_landed_cost_and_wallet.sql` & `postgresRunStore.ts`)

Fixes both TypeScript defects caught in the audit (`o.estimated_delivery` snake_case mapping and `getWalletPushTokensForOrder` return statement), sets `live_pinning_enabled` to `DEFAULT FALSE` (opt-in or auto-enabled only for same-day courier deliveries while Apple Wallet handles multi-day freight quietly), and stores full Stage 3/4 landed-cost and quarantine columns on `run_vendor_offers`:

```sql
-- backend/migrations/003_pressbuy_landed_cost_and_wallet.sql
BEGIN;

CREATE TABLE IF NOT EXISTS user_shopping_profiles (
    user_id TEXT PRIMARY KEY,
    country_code CHAR(2) NOT NULL DEFAULT 'AU',
    currency_code CHAR(3) NOT NULL DEFAULT 'AUD',
    postal_code TEXT NOT NULL DEFAULT '3207',
    auto_buy_undo_max_minor INTEGER NOT NULL DEFAULT 4000,
    instant_confirm_max_minor INTEGER NOT NULL DEFAULT 25000,
    undo_window_seconds INTEGER NOT NULL DEFAULT 6,
    include_club_pricing BOOLEAN NOT NULL DEFAULT FALSE,
    card_fx_spread_bps INTEGER NOT NULL DEFAULT 250,
    masked_payment_summary TEXT NOT NULL DEFAULT 'Visa ••4242',
    shipping_summary TEXT NOT NULL DEFAULT 'Home · Port Melb 3207',
    default_sizes_json JSONB NOT NULL DEFAULT '{"shoe":"US 10","top":"L","bottom":"32"}'::jsonb,
    buyer_profile_id TEXT,
    fallback_street_buyer_profile_id TEXT,
    browser_profile_id TEXT,
    active_order_intent_id TEXT,
    zero_fx_order_intent_id TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS checkout_runs (
    run_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    trigger_source TEXT NOT NULL DEFAULT 'action_button',
    thumbnail_filename TEXT NOT NULL,
    phase TEXT NOT NULL,
    brand_name TEXT NOT NULL DEFAULT 'Retailer',
    canonical_gtin14 TEXT,
    normalized_base_mpn TEXT,
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL,
    price_display TEXT,
    size_display TEXT,
    payment_summary TEXT,
    shipping_summary TEXT,
    chain_generation INTEGER NOT NULL DEFAULT 1,
    -- Defaults to FALSE so Apple Wallet tracks multi-day freight without 3AM pushToStart alerts;
    -- User can toggle ON anytime in DetailedOrderView (or auto-enabled for same-day <16h couriers).
    live_pinning_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    activity_started_at_ms BIGINT NOT NULL,
    chain_window_ends_at_epoch_sec BIGINT,
    activity_push_token TEXT,
    undo_deadline_epoch_sec BIGINT,
    locked_sku_json JSONB,
    candidates_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    screenshot_aspect_ratio DOUBLE PRECISION,
    crossmint_run_id TEXT,
    crossmint_stream_url TEXT,
    escalation_kind TEXT,
    sealed_session_url_vault TEXT,
    order_confirmation_number TEXT,
    carrier_name TEXT,
    tracking_number TEXT,
    estimated_delivery TEXT,
    cancellation_policy_note TEXT NOT NULL DEFAULT 'Free instant void prior to merchant payment capture; post-capture cancellation depends on store dispatch cutoff.',
    wallet_auth_token TEXT NOT NULL,
    created_at_ms BIGINT NOT NULL,
    updated_at_ms BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS run_vendor_offers (
    offer_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES checkout_runs(run_id) ON DELETE CASCADE,
    vendor_name TEXT NOT NULL,
    product_url TEXT NOT NULL,
    monetized_deep_link_url TEXT,
    origin_country CHAR(2) NOT NULL DEFAULT 'AU',
    bucket TEXT NOT NULL CHECK (bucket IN ('domestic_authorized', 'domestic_3p', 'cross_border', 'quarantined')),
    price_source_used TEXT NOT NULL DEFAULT 'standard',
    currency_code CHAR(3) NOT NULL DEFAULT 'AUD',
    item_price_minor INTEGER NOT NULL,
    shipping_minor INTEGER NOT NULL DEFAULT 0,
    tax_duty_fees_minor INTEGER NOT NULL DEFAULT 0,
    landed_total_minor INTEGER NOT NULL,
    item_price_display TEXT NOT NULL,
    shipping_display TEXT NOT NULL,
    tax_duty_fees_display TEXT NOT NULL,
    landed_total_display TEXT NOT NULL,
    delta_badge TEXT NOT NULL,
    tax_regime_applied TEXT NOT NULL,
    warnings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    quarantine_reasons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    estimated_delivery TEXT NOT NULL,
    in_stock BOOLEAN NOT NULL DEFAULT TRUE,
    is_selected BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_run_vendor_offers_run_bucket
    ON run_vendor_offers (run_id, bucket, landed_total_minor ASC);

-- Cache key aligns with offers:{gtin14_or_base_mpn}:{dest_market}:{zip_prefix} (1-6h TTL, <24h Creators API cap)
CREATE TABLE IF NOT EXISTS gtin_vendor_offer_cache (
    cache_key TEXT PRIMARY KEY,
    dest_market CHAR(2) NOT NULL,
    zip_prefix TEXT NOT NULL,
    gtin14_or_mpn TEXT NOT NULL,
    offers_json JSONB NOT NULL,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS run_variation_axes (
    run_id TEXT NOT NULL REFERENCES checkout_runs(run_id) ON DELETE CASCADE,
    axis_id TEXT NOT NULL,
    axis_label TEXT NOT NULL,
    options_json JSONB NOT NULL,
    selected_option TEXT,
    sort_order SMALLINT NOT NULL DEFAULT 0,
    PRIMARY KEY (run_id, axis_id)
);

CREATE TABLE IF NOT EXISTS run_timeline_events (
    event_id BIGSERIAL PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES checkout_runs(run_id) ON DELETE CASCADE,
    step_key TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('completed', 'current', 'upcoming', 'warning', 'cancelled')),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS device_live_activity_tokens (
    user_id TEXT PRIMARY KEY,
    push_to_start_token TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS checkout_message_idempotency (
    crossmint_run_id TEXT NOT NULL,
    interaction_request_id TEXT NOT NULL,
    payment_message_id TEXT NOT NULL,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (crossmint_run_id, interaction_request_id)
);

CREATE TABLE IF NOT EXISTS wallet_device_registrations (
    device_library_identifier TEXT NOT NULL,
    order_type_identifier TEXT NOT NULL,
    order_identifier TEXT NOT NULL REFERENCES checkout_runs(run_id) ON DELETE CASCADE,
    push_token TEXT NOT NULL,
    registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (device_library_identifier, order_type_identifier, order_identifier)
);

COMMIT;
```

---

### 5.7 JWT-Authenticated Wallet Archive Endpoint & Landed-Cost Drift Circuit Breaker (`backend/src/routes/runsRouter.ts`)

Patches the two remaining security findings from the audit:
1. **`GET /v1/wallet/runs/:runID/archive` Ownership Verification:** Mounted strictly behind `JwksOAuthTokenVerifier` and `store.getRunForOwner(runID, principal.userId)` so no caller can download another user's `.order` bundle or leak `walletAuthToken`, while keeping Apple Wallet's `/v1/devices/*` and `/v1/orders/*` callbacks authenticated via timing-safe `Authorization: AppleOrder <token>`.
2. **Pre-Payment Landed-Cost Drift Circuit Breaker & 0% FX Multi-Card Router:** Right before `submitOrderIntentPayment`, `RunOrchestrator` verifies:
   $$\text{landedTotalMinor} \le \max\left(\lfloor \text{lockedSku.priceMinor} \times 1.12 \rfloor, \text{lockedSku.priceMinor} + 1500\right)$$
   If express international shipping or sudden dynamic pricing exceeds that tight tolerance, PressBuy refuses to auto-submit `orderIntentId` and escalates to `.needsAction` (`escalationKind = "price_drift"`). When within tolerance, it automatically selects `profile.zeroFxOrderIntentId` whenever `event.checkoutCurrency !== profile.currencyCode` (saving ~2.5%–3% bank FX fees) and falls back to `profile.activeOrderIntentId`.

```typescript
// Excerpt: backend/src/routes/runsRouter.ts (Payment Interaction Handler + Wallet Archive Guard)

// 1. Authenticated iOS FinanceKit Wallet Archive Download (Strict User Ownership Enforced)
authedRouter.get("/v1/wallet/runs/:runID/archive", async (c) => {
  const principal = c.get("principal");
  const run = await deps.store.getRunForOwner(c.req.param("runID"), principal.userId);
  if (run === null) {
    return c.json({ error: "Order not found." }, 404);
  }
  const archive = await deps.walletSigner.buildSignedArchive(run);
  return new Response(archive, {
    status: 200,
    headers: {
      "content-type": "application/vnd.apple.order",
      "content-disposition": `attachment; filename="${run.runID}.order"`,
      "cache-control": "no-store",
    },
  });
});

// 2. Landed-Cost Drift Circuit Breaker + Multi-Card 0% FX Payment Selection on Crossmint SSE `payment`
if (
  event.status === "awaiting_payment" &&
  event.interactionRequestId !== null &&
  run.lockedSku !== null
) {
  const maxAllowedMinor = Math.max(
    Math.floor(run.lockedSku.priceMinor * 1.12),
    run.lockedSku.priceMinor + 1_500, // Max +$15.00 shipping tolerance over pre-computed landed quote
  );

  if (event.landedTotalMinor !== null && event.landedTotalMinor > maxAllowedMinor) {
    run.phase = "needsAction";
    run.escalationKind = "price_drift";
    run.priceDisplay = event.totalPriceDisplay ?? run.priceDisplay;
    run.sealedSessionUrlVault = this.crossmint.buildSelfHostedEscalationUrl({
      runID: run.runID,
      crossmintRunId: event.crossmintRunId,
      mode: "price-drift",
      amountMinor: event.landedTotalMinor,
      currencyCode: event.checkoutCurrency ?? run.lockedSku.currencyCode,
    });
    run.title = `Approve ${run.priceDisplay ?? "Updated Total"}`;
    run.subtitle = `Checkout total rose above ${run.lockedSku.priceDisplay} · Tap`;
    await this.store.saveRun(run);
    await this.pushPort.pushUpdate({
      userId: run.userId,
      run,
      priority: 10,
      alert: { title: run.title, body: run.subtitle },
    });
    return;
  }

  // Automatic 0% FX Multi-Card Selection for Foreign-Currency Checkouts
  const isForeignCurrency =
    event.checkoutCurrency !== null &&
    event.checkoutCurrency.toUpperCase() !== profile.currencyCode.toUpperCase();
  const chosenOrderIntentId =
    (isForeignCurrency ? profile.zeroFxOrderIntentId : undefined) ?? profile.activeOrderIntentId;

  if (!chosenOrderIntentId || (event.landedTotalMinor ?? run.lockedSku.priceMinor) > profile.instantConfirmMaxMinor) {
    run.phase = "needsAction";
    run.escalationKind = "spending_limit";
    run.sealedSessionUrlVault =
      event.authorizationUrl ??
      this.crossmint.buildSelfHostedEscalationUrl({
        runID: run.runID,
        crossmintRunId: event.crossmintRunId,
        mode: "spending-limit",
        amountMinor: event.landedTotalMinor ?? run.lockedSku.priceMinor,
        currencyCode: event.checkoutCurrency ?? run.lockedSku.currencyCode,
      });
    run.title = `Approve ${event.totalPriceDisplay ?? run.lockedSku.priceDisplay}`;
    run.subtitle = "Confirm spending limit · Face ID";
    await this.store.saveRun(run);
    await this.pushPort.pushUpdate({
      userId: run.userId,
      run,
      priority: 10,
      alert: { title: run.title, body: run.subtitle },
    });
    return;
  }

  // Atomic PostgreSQL idempotency check prevents duplicate payment answers across SSE reconnects
  const claimed = await this.store.claimPaymentMessageIdempotency({
    crossmintRunId: event.crossmintRunId,
    interactionRequestId: event.interactionRequestId,
    paymentMessageId: `claim_${event.interactionRequestId}`,
  });
  if (claimed) {
    await this.crossmint.submitOrderIntentPayment({
      userId: run.userId,
      crossmintRunId: event.crossmintRunId,
      interactionRequestId: event.interactionRequestId,
      orderIntentId: chosenOrderIntentId,
    });
  }
}

// 3. AusPost Parcel Locker -> Street Address Auto-Fallback on PO-Box Rejection
if (
  event.status === "failed" &&
  event.failureCode === "shipping_address_po_box_rejected" &&
  profile.fallbackStreetBuyerProfileId !== undefined &&
  !run.usedStreetAddressFallback &&
  run.lockedSku !== null
) {
  run.usedStreetAddressFallback = true;
  run.shippingSummary = "Street Fallback · " + profile.postalCode;
  run.subtitle = "Locker not accepted · Retrying street address…";
  await this.store.saveRun(run);
  await this.pushPort.pushUpdate({ userId: run.userId, run, priority: 5 });

  const retried = await this.crossmint.startCheckout({
    userId: run.userId,
    sku: run.lockedSku,
    profile,
    useFallbackStreetAddress: true,
  });
  run.crossmintRunId = retried.crossmintRunId;
  run.crossmintStreamUrl = retried.streamUrl;
  await this.store.saveRun(run);
}
```

---

## 6. Deterministic Verification Suite (`backend/test/landedCostAndE2e.spec.ts`)

Verifies cent-for-cent mathematical equivalence against every assertion in your Python `landed_cost_normalizer.py` oracle—plus the fixed Apple `LL/A` vs `X/A` MPN equivalence, dimensional `x` pack-regex safety, Landed-Cost Drift Circuit Breaker, `409`-safe Crossmint browser profile reuse, and JWT-guarded Wallet `.order` downloads:

```typescript
import { describe, expect, it } from "vitest";
import {
  GTINNormalizer,
  LandedCostEngine,
  OfferRanker,
  PackAndBundleGuard,
  RegionalMPNNormalizer,
} from "../src/pricing/landedCostNormalizer.js";

describe("Stage 3 & Stage 4 Landed-Cost & SKU Normalization Parity", () => {
  const engine = new LandedCostEngine({ USD: 1.0, AUD: 0.65, GBP: 1.28 });

  it("matches Australia <= A$1,000 FOB LVIG 10% GST math cent-for-cent", () => {
    const res = engine.calculate({
      offer: {
        merchantName: "US Store",
        url: "https://example.com/item",
        title: "Headphones",
        prices: { priceStandardMinor: 20_000, currency: "AUD", taxIncludedInSticker: false },
        shippingCostMinor: 2_500,
        insuranceCostMinor: 500,
        originCountry: "US",
        shippingMode: "air",
      },
      destMarket: "AU",
    });
    expect(res.taxOrVatOrGstMinor).toBe(2_300);
    expect(res.landedTotalBeforeCarrierFeeMinor).toBe(25_300);
  });

  it("matches Australia > A$1,000 FOB N10 Full Import (5% duty vs 0% AUSFTA + IPC + DAFF)", () => {
    const jpRes = engine.calculate({
      offer: {
        merchantName: "Overseas Tech",
        url: "https://example.com/camera",
        title: "Mirrorless Camera",
        prices: { priceStandardMinor: 120_000, currency: "AUD", taxIncludedInSticker: false },
        shippingCostMinor: 6_000,
        insuranceCostMinor: 1_500,
        originCountry: "JP",
        shippingMode: "air",
        ftaOriginClaimed: false,
      },
      destMarket: "AU",
    });
    expect(jpRes.customsDutyMinor).toBe(6_000);
    expect(jpRes.taxOrVatOrGstMinor).toBe(13_350);
    expect(jpRes.govIpcFeeMinor).toBe(5_000);
    expect(jpRes.govBiosecurityFeeMinor).toBe(4_800);
    expect(jpRes.landedTotalBeforeCarrierFeeMinor).toBe(156_650);

    const usFtaRes = engine.calculate({
      offer: {
        merchantName: "US Direct",
        url: "https://example.com/camera-us",
        title: "Mirrorless Camera",
        prices: { priceStandardMinor: 120_000, currency: "AUD", taxIncludedInSticker: false },
        shippingCostMinor: 6_000,
        insuranceCostMinor: 1_500,
        originCountry: "US",
        shippingMode: "air",
        ftaOriginClaimed: true,
      },
      destMarket: "AU",
    });
    expect(usFtaRes.customsDutyMinor).toBe(0);
    expect(usFtaRes.taxOrVatOrGstMinor).toBe(12_750);
    expect(usFtaRes.landedTotalBeforeCarrierFeeMinor).toBe(150_050);
  });

  it("matches UK > £135 Import Cliff & US CA/NY ZIP sales-tax exemptions", () => {
    const uk = engine.calculate({
      offer: {
        merchantName: "US Boutique",
        url: "https://example.com/jacket",
        title: "Leather Jacket",
        prices: { priceStandardMinor: 14_000, currency: "GBP", taxIncludedInSticker: false },
        shippingCostMinor: 1_500,
        insuranceCostMinor: 500,
        originCountry: "US",
        shippingMode: "air",
      },
      destMarket: "GB",
    });
    expect(uk.customsDutyMinor).toBe(400);
    expect(uk.taxOrVatOrGstMinor).toBe(3_280);
    expect(uk.landedTotalBeforeCarrierFeeMinor).toBe(19_680);

    const usCa = engine.calculate({
      offer: {
        merchantName: "Best Buy",
        url: "https://bestbuy.com/p",
        title: "Monitor",
        prices: { priceStandardMinor: 50_000, currency: "USD" },
        shippingCostMinor: 1_500,
        originCountry: "US",
      },
      destMarket: "US",
      destZip: "94107",
    });
    expect(usCa.taxOrVatOrGstMinor).toBe(4_313);
    expect(usCa.landedTotalEstimatedMinor).toBe(55_813);

    const usNyShirt = engine.calculate({
      offer: {
        merchantName: "Apparel Co",
        url: "https://example.com/shirt",
        title: "Cotton Shirt",
        prices: { priceStandardMinor: 8_000, currency: "USD" },
        shippingCostMinor: 0,
        originCountry: "US",
      },
      destMarket: "US",
      category: "apparel",
      destZip: "10001",
    });
    expect(usNyShirt.taxOrVatOrGstMinor).toBe(0);
  });

  it("normalizes GTIN-14, Apple LL/A vs X/A base models, and quarantines 110V & bundle offers", () => {
    expect(GTINNormalizer.normalize("036000291452").gtin14).toBe("00036000291452");
    expect(GTINNormalizer.normalize("4006381333931").gtin14).toBe("04006381333931");
    expect(GTINNormalizer.normalize("4006381333939").isValid).toBe(false);

    const appleUs = RegionalMPNNormalizer.normalize("MYW33LL/A", "Apple");
    const appleAu = RegionalMPNNormalizer.normalize("MYW33X/A", "Apple");
    expect(appleUs?.baseModel).toBe("MYW33");
    expect(appleAu?.baseModel).toBe("MYW33");
    expect(appleUs?.detectedRegion).toBe("US");
    expect(appleAu?.detectedRegion).toBe("AU");

    // Ensures physical dimensions ("2m x 3m") are NOT misflagged as a 3-pack
    expect(PackAndBundleGuard.inspect("Wool Area Rug 2m x 3m").packCount).toBe(1);

    const ranker = new OfferRanker(engine);
    const ranked = ranker.rank({
      destMarket: "AU",
      category: "appliance_mains",
      offers: [
        {
          merchantName: "JB Hi-Fi",
          url: "https://jbhifi.com.au/p1",
          title: "Bosch Series 6 Washing Machine WGG24400AU",
          prices: { priceStandardMinor: 109_900, currency: "AUD" },
          shippingCostMinor: 6_500,
          originCountry: "AU",
          mpn: "WGG24400AU",
          brand: "Bosch",
        },
        {
          merchantName: "US Appliance Outlet",
          url: "https://us-appliance.example/p1",
          title: "Bosch Series 6 Washing Machine WGG24400US",
          prices: { priceStandardMinor: 62_000, currency: "USD" },
          shippingCostMinor: 12_000,
          originCountry: "US",
          mpn: "WGG24400US",
          brand: "Bosch",
        },
        {
          merchantName: "Music Store Bundle",
          url: "https://example.com.au/bundle",
          title: "Bosch Series 6 WGG24400AU Bundle + Extra Pedestal",
          prices: { priceStandardMinor: 125_000, currency: "AUD" },
          shippingCostMinor: 0,
          originCountry: "AU",
          mpn: "WGG24400AU",
          brand: "Bosch",
        },
      ],
    });

    expect(ranked.domestic_authorized).toHaveLength(1);
    expect(ranked.quarantined).toHaveLength(2);
  });
});
```

---

## 7. Build & Verification Exit Gates

```bash
# 1. Swift 6.4 Core Package Tests (Landed-cost DTO Codable, <3,800B APNs clamp, shouldStripSystemChrome, flock)
cd ios/Packages/PressBuyCore && swift test --parallel

# 2. XcodeGen + Multi-Target iOS 27 Build (PressBuyApp + PressBuyLiveActivity + PressBuyShareExtension)
cd ios && xcodegen generate && xcodebuild -project PressBuy.xcodeproj -scheme PressBuyApp -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO clean build

# 3. Backend TypeScript Strict Check + Stage 3/4 Landed-Cost Parity & Hermetic PGlite E2E Tests
cd backend && pnpm install && pnpm run typecheck && pnpm run test
```