# PressBuy build specification (owner's requirements, condensed)

The owner's full specification, kept with its exact numbers. Where this file and
`docs/reference/PressBuy_Architecture_Reference.md` disagree, THIS file wins (the reference is an earlier
draft: it uses basis points and different column names). Where this file and `docs/CONTRACT.md` disagree
on a JSON shape or route, the contract wins.

PressBuy (`com.pressbuy.app`) is an iPhone Action Button, Share Sheet and Visual Intelligence
screen-to-checkout app: Universal Commerce Protocol (`/.well-known/ucp`), direct Crossmint Agent Checkouts
REST + SSE (`https://www.crossmint.com/api/unstable/agent-checkouts`), a self-hosted Crossmint card / order-intent
site, a Stage 3/4 multi-vendor normalisation and US/UK/AU landed-cost engine, Apple Wallet order tracking
(`.order` PKCS#7 + FinanceKit) and a 7 h 50 min (28,200,000 ms) continuous Dynamic Island renewal.
This build is a BAKE-OFF test app: every third-party option is implemented side by side and scored.

Defaults: APP_GROUP_ID `group.com.pressbuy.app.shared`; KEYCHAIN_GROUP `$(AppIdentifierPrefix)com.pressbuy.app.shared`;
URL_SCHEME `pressbuy`; BG_UPLOAD_SESSION_ID `com.pressbuy.app.capture.upload`; WALLET_ORDER_TYPE_ID
`order.com.pressbuy.purchase`; CROSSMINT_API_BASE_URL `https://www.crossmint.com/api/unstable`.

No placeholders, no `TODO`/`FIXME`, no `any` in TypeScript, no mocked SQL or crypto in production code.

## S2. Swift concurrency laws

- Every struct, enum, class, ActivityAttributes, error, file lock, URL validator, image pipeline and HTTP client in
  PressBuyCore is explicitly `nonisolated` and `Sendable`.
- Never `lazy var` on a `nonisolated final class: Sendable`. `OrchestratorClient.backgroundSession` is an eagerly
  initialised `private let backgroundSession: URLSession` set in `init()`.
- `Task.detached` is banned. Offload synchronous CPU / IO / Vision work with `@concurrent nonisolated` async functions.
- Zero `@unchecked Sendable`.
- iOS-27/26-only symbols are gated with `#if canImport(FoundationModels)`, `#if canImport(VisualIntelligence)`,
  `#if canImport(FinanceKit)` and `#available`.

## S3. Pluggable multi-option providers (`backend/src/providers/`)

Every external dependency has several switchable adapters behind one interface per stage, chosen by environment
variable, with automatic primary -> secondary failover and deterministic offline test adapters. All options are
documented in `.env.example`.

1. **Stage-1 VLM crop / OCR / classification** (`VLM_PROVIDER`, `VLM_FALLBACK_PROVIDER`)
   - `anthropic_haiku_5_5` (default): Claude Haiku ($0.10/$0.50 per 1M tokens), strict `< 90,000` input-token guard
     (avoids the 100K 5x pricing cliff), Zero-Data-Retention headers.
   - `openai_gpt6_luna`: structured JSON output adapter.
   - `anthropic_sonnet_escalation`: Claude Sonnet, invoked only when confidence `< 0.75` or multi-item social
     disambiguation is needed. No unverified zoom-crop loops on the hot path.
   - (added) `rork_gateway`: the same task through Rork's built-in AI gateway, so the stage works with no key.
2. **Stage-2 visual and open-web product discovery** (`VISUAL_SEARCH_PROVIDER`, `VISUAL_SEARCH_FALLBACK_PROVIDER`)
   - `searchapi_lens` (default): SearchApi.io `google_lens` (`search_type=visual_matches` + normalised float `crop` +
     OCR `q`) -> `google_shopping` (`gl=au|gb|us`) -> `google_product_offers` + zero-credit `google_resolve` to unwrap
     every `/goto` redirect into a direct merchant URL.
   - `vector_synonyms_hybrid`: dual-embedding cache lookup (`QDRANT_URL` or `TURBOPUFFER_API_KEY`) returning in
     `< 600 ms` on hits, falling back to `searchapi_lens` on misses and writing verified matches back.
   - `channel3_licensed`: Channel3 `POST /v1/image-search` + Shopify Global Catalog MCP (`catalog.like`) + eBay Browse
     API (`search_by_image`).
   - `serpapi_enterprise`: SerpApi direct `<= 500 KB` image upload (`image_id`) -> `google_lens` ->
     `google_immersive_product`.
   - `serpent_crawlerdata_lowcost`: Serpent API Google Lens ($0.29/1K) + CrawlerData All-Sellers Shopping
     ($0.30–$1.00/1K, all sellers + shipping + total in one call).
   - (added candidates from the reference) `brightdata_lens`, `ebay_browse_image`.
3. **Stage-3 regional US / UK / AU retail and marketplace feeds** (`CATALOG_FEED_PROVIDERS`, comma-separated, parallel fan-out)
   - `pricesapi_io` (primary AU/GB/US): credit-optimal tiering — 0-credit Catalog Lookup first -> 1-credit Product
     Snapshot on known product ids -> 10-credit Live Search strictly on uncached GTIN/MPN misses.
   - `logimu_amazon`: `amazon.com.au`, `amazon.co.uk`, `amazon.com`, `walmart.com`. NEVER configure Keepa for
     Australia (its 11 domains exclude amazon.com.au). Optional `amazon_creators_api` adapter.
   - `shopify_global_mcp`: Shopify Global Catalog MCP (`catalog.query` / `catalog.context`).
   - `firecrawl_alexandria`: Firecrawl Alexandria structured retail/coupon providers and `/scrape` (`product` format,
     1 credit). NEVER call the retired `/extract` (HTTP 410 since 10 Dec 2026).
   - `deepscout_ean_free`: EAN-free cross-store matching on non-affiliate domestic anchors (Bunnings, JB Hi-Fi
     non-feed SKUs, Costco, REI).
   - `affiliate_direct_feeds`: normalised feed reader for Commission Factory (AU), Awin (UK), Impact, CJ, Rakuten and
     Affiliate.com (AffiliFeed).
   - (added candidates) `oxylabs_amazon`, `crawlerdata_all_sellers`.
4. **Stage-4 FX and US ZIP sales tax** (`FX_PROVIDER`, `US_TAX_PROVIDER`)
   - `FX_PROVIDER`: `rba_ecb_openexchangerates` (hourly cached rates to USD, consumer card spread
     `CARD_FX_SPREAD_PPM` default `20000` = 2.0%, `0` when the user vaults a `zero_fx_order_intent_id` card) +
     `static_fallback`. (added) `wise_rates`.
   - `US_TAX_PROVIDER`: `local_zip_rules` (5-digit / 3-digit ZIP table with apparel / shipping / grocery exemptions) +
     optional `taxjar` or `avalara` live override. (added) `stripe_tax`.
5. **Checkout execution** (`CHECKOUT_EXECUTION_STRATEGY`)
   - `ucp_then_crossmint` (default): probe `https://<merchant-domain>/.well-known/ucp` for native single-merchant UCP
     checkout in US, AU and CA (< 3 s, $0.00 Crossmint fee, dynamic `continue_url` escalation); fall back to direct
     Crossmint Agent Checkouts REST + SSE `streamUrl`.
   - `crossmint_only`.
   - `rye_or_evervault_passthrough`: `CheckoutExecutionProvider` adapter for Rye Universal Checkout API or a
     self-hosted Evervault / Basis Theory PCI forward proxy + browser fleet.
   - (added) `dry_run`: simulated checkout, the default for this test app; never contacts a merchant.
6. **Dual URL and deep-link attribution** (`DEEPLINK_MONETIZATION_PROVIDER`)
   - INVARIANT: every offer stores two URLs. `canonicalCheckoutUrl` — clean unwrapped HTTPS merchant PDP, always the
     one passed to Crossmint `request.startUrl` and UCP probes. `affiliateOutboundUrl` — optional Commission Factory /
     Awin / Impact / Channel3 / Button app-to-app deep link (falls back to the canonical URL if `api.usebutton.com` is
     unreachable), used only when the user taps "Open in Store App".

## S4. Stage 3 and 4 normalisation and landed-cost engine (`backend/src/pricing/`)

All currency, duty, GST / VAT / sales-tax and FX maths use BigInt minor units and parts-per-million rates
(1_000_000 = 100%) with half-up integer division: `(minor * ratePpm + 500_000n) / 1_000_000n`. Never floating point.

### gtinAndMpnNormalizer.ts

- GTIN: strip non-digits; accept lengths 8, 12, 13, 14; left-pad to 14; validate the GS1 Mod-10 check digit over
  `gtin14[0..12]` with weights 3,1,3,1…; flag restricted-circulation / variable-weight / in-store prefixes
  (`gtin14.slice(1, 3)` in {"02","04"} or "20" <= prefix <= "29").
- Apple region regex, NON-GREEDY base:
  `/^(?<base>[A-Z0-9]{4,}?)(?<suffix>LL\/A|B\/A|X\/A|ZP\/A|J\/A|C\/A|D\/A|F\/A)$/` so `MYW33LL/A` (US), `MYW33B/A` (GB)
  and `MYW33X/A` (AU) all give `baseModel = "MYW33"`.
- Slash colour / variant codes: `/^(?<base>[A-Z0-9-]{4,})\/(?<color>[A-Z]{1,3})$/` — `WH-1000XM5/B` ->
  `baseModel "WH1000XM5"`, `colorCode "B"`.
- Trailing regional suffixes: `/^(?<base>[A-Z0-9]{4,}?)(?<region>AU|NZ|UK|GB|US|NA|EU|CA|JP)$/`, `UK -> GB` —
  `WGG24400AU` and `WGG24400US` -> `baseModel "WGG24400"`.
- Electrical guard for `appliance_mains`: 110V/60Hz = US, CA, JP, TW, MX; 230V/50Hz = AU, NZ, GB, IE, DE, FR, IT, ES,
  NL, SG, HK. Crossing 110V <-> 230V emits `VOLTAGE_MISMATCH` (hard quarantine); same voltage but different plug
  standard (e.g. GB -> AU) emits a `PLUG_TYPE_DIFFERENCE` warning.

### packAndBundleGuard.ts

- Explicit pack phrases, case-insensitive: `/\b(?:pack|box|set|case)\s+of\s*(\d+)\b/i`,
  `/\b(\d+)\s*[-\s]?(?:pack|pk|count|ct|pcs|pieces)\b/i`, `/\btwin\s+pack\b/i` -> 2.
- Shorthand multiplier, case-sensitive lower-case `x` / `×`, with look-arounds:
  `/(?<!\d)(?<!\d\s)(?<!Series\s)(?<!series\s)(?<!Model\s)(?<!Fujifilm\s)(?<!Moto\s)[x×]\s*([2-9]|\d{2,})\b(?!\s*(?:mm|cm|m|in|inch|inches|ft|px|hz|Hz|GB|TB|gb|tb|W|V|MP|x)\b)/`
  so "24 x 36 Oak Poster Frame", "2560 x 1440 Gaming Monitor", "200 x 300 cm Rug" and "Xbox Series X 2TB" give
  packCount 1, while "Aesop Hand Wash 500mL x 2" gives 2 and "Bosch Dust Bags x5" gives 5.
- Bundles: `bundle`, `starter kit`, `combo`, `+ bonus/extra/…`. Non-new: `refurbished` / `renewed`,
  `open-box` / `ex-display`, `used` / `pre-owned`.

### landedCostEngine.ts

Keep `priceStandardMinor`, `priceDiscountedMinor`, `priceCouponVerifiedMinor`, `priceClubMinor` separate
(`includeClubPricing` defaults false). Unverified promo banners never overwrite the sticker.

**Australia (AUD)**
- Domestic (`originCountry === "AU"`): sticker includes 10% GST; total = goodsFob + shipping + insurance; regime
  `AU_DOMESTIC_GST_INCLUDED`; add warning `AU_3P_MARKETPLACE_SELLER` for marketplace_3p.
- Cross-border, goods FOB <= A$1,000.00: warning `CROSS_BORDER_IMPORT:non_domestic_acl_warranty_risk`; 10% LVIG GST on
  (goodsFob + shipping + insurance) unless `taxIncludedInSticker === true`; 0 duty; regime `AU_IMPORT_LVIG_LE_1000_FOB`.
- Cross-border, goods FOB > A$1,000.00: N10 Full Import Declaration. Duty 0% if `ftaOriginClaimed` and origin in
  AU_FTA_PARTNERS (US, GB, CN, NZ, JP, KR, SG, CA, VN, MY, TH, ID), else `customDutyRate` or 5% default, on goodsFob.
  VoTI = goodsFob + duty + shipping + insurance; 10% GST on VoTI; ABF Import Processing Charge A$50.00 (goodsFob <
  A$10,000) or A$152.00 (>= A$10,000); DAFF biosecurity A$48.00 (air) or A$71.00 (sea); plus A$45.00 estimated courier
  disbursement. `landedTotalBeforeCarrierFee` and `landedTotalEstimated` are tracked separately. Regime
  `AU_IMPORT_N10_GT_1000_FOB`.

**United Kingdom (GBP)**
- VAT 0% on books, children_apparel, groceries; otherwise 20%.
- Domestic (`GB`): VAT included; regime `UK_DOMESTIC_VAT_INCLUDED`.
- Cross-border <= £135.00 FOB: 20% POS VAT on (goodsFob + shipping + insurance) unless included; 0 duty; regime
  `UK_IMPORT_POS_VAT_LE_135`.
- Cross-border > £135.00 FOB: CIF = goodsFob + shipping + insurance; duty 0% with `ftaOriginClaimed` and origin in
  UK_FTA_PARTNERS, else 2.5% default on CIF; 20% import VAT on (CIF + duty); plus £12.00 carrier clearance fee; regime
  `UK_IMPORT_DUTY_AND_VAT_GT_135`.

**United States (USD)** — ZIP prefix rules
- `100` NY 8.875%, shipping taxable, apparel under $110 exempt
- `941` SF 8.625%, shipping exempt
- `900` LA 9.50%, shipping exempt
- `787` TX 8.25%, shipping taxable
- `606` IL 10.25%, shipping exempt
- `981` WA 10.35%, shipping taxable
- `191` PA 8.00%, apparel exempt
- `972` OR 0%
- `198` DE 0%
- national fallback 7.25% with warning `US_TAX_ESTIMATED`

FX: convert the offer currency to the destination currency through the FX table, then apply the card FX spread
(`cardFxSpreadPpm`, 0 for a zero-FX card) to foreign-currency amounts.

### offerRanker.ts

- Quarantine offers that fail: `isBundle` (when `!allowBundles`), `packCount !== targetPackCount`,
  `detectedCondition !== "new"` (when `!allowNonNew`), `VOLTAGE_MISMATCH`, or `isRestrictedCirculation`. Record the
  exact `quarantineReasons`.
- Partition remaining in-stock offers into `domestic_authorized`, `domestic_3p`, `cross_border` (plus `quarantined`),
  each sorted ascending by (landedTotalEstimatedMinor, unitLandedCostMinor).
- Never join cross-store offers on GTIN alone: verify gtin14 + baseModel + packCount coherence before merging into
  one comparison table.

### pricing.spec.ts must assert

1. AU <= A$1,000 cross-border LVIG: A$200 + A$25 ship + A$5 ins -> A$23.00 GST, A$253.00 total.
2. AU > A$1,000 N10 5% duty: A$1,200 JP camera + A$60 ship + A$15 ins -> A$60.00 duty, A$133.50 GST, A$50 IPC,
   A$48 DAFF air -> A$1,566.50 before carrier, A$1,611.50 estimated.
3. AU > A$1,000 with AUSFTA 0% duty: A$1,200 US camera -> A$0.00 duty, A$127.50 GST -> A$1,500.50 before carrier.
4. UK > £135 cliff: £140 + £15 ship + £5 ins -> £4.00 duty, £32.80 VAT -> £196.80 before the £12 carrier fee; plus
   zero-rated UK books / children's apparel.
5. US ZIP tax: 94107 CA shipping exempt, $500 + $15 -> $43.13 tax, $558.13 total; 10001 NY apparel under $110 -> $0.00 tax.
6. GTIN Mod-10 + restricted 02/04/20-29 prefixes; MPN `MYW33LL/A == MYW33X/A == "MYW33"` and
   `WGG24400AU == WGG24400US == "WGG24400"`; pack guard rejecting "24 x 36 Frame" / "2560 x 1440 Monitor" /
   "Xbox Series X 2TB" while catching "500mL x 2" / "x5", bundles, refurbs, and the 110V -> 230V appliance_mains
   quarantine; promo-price isolation (standard vs coupon-verified vs club).

## S5. Features

### 5.2 The 7 h 50 min renewal

- `PurchaseActivityAttributes` carries `runID`, `chainGeneration`, `thumbnailFilename`; `ContentState` carries
  `chainWindowEndsAt` (Unix epoch seconds).
- `ActivityRotationScheduler` schedules an exact 28,200,000 ms timer (injectable `nowMs` and `sleepMs` clocks) for
  active `purchased` / `shipped` orders while `livePinningEnabled == true`.
- Rollover: (1) APNs `event: "end"` (`dismissal-date: now`) to the expiring `activityPushToken`; (2) 350 ms settle
  delay; (3) `chainGeneration += 1`, `chainWindowEndsAtEpochSec = nextStartSec + 28_200`, `activityPushToken = null`
  persisted; (4) APNs `event: "start"` (`"input-push-token": 1`, `"relevance-score": 100.0`,
  `alert: { title: "", body: "" }` on silent renewal) to the `pushToStartToken`; (5) the app's `LiveActivityTokenSync`
  (started in `PressBuyApp.init()`) posts the new per-activity token to `/v1/devices/live-activity-tokens`.
- Show `7H50M · #N` and a live countdown (`Renews 7:49:12`) in the expanded Dynamic Island and on the order screen,
  with a Pause / Resume 7h 50m Continuous Tracking toggle.

### 5.3 Apple Wallet order tracking

- `InMemoryWalletOrderSigner` (node-forge + JSZip) builds signed `application/vnd.apple.order` archives in memory:
  `order.json` (`schemaVersion: 1`, `orderTypeIdentifier: "order.com.pressbuy.purchase"`,
  `orderManagementURL: "pressbuy://runs/<runID>/detail"`, `webServiceURL`, per-order >= 16-byte random hex
  `authenticationToken`, merchant, line items, landed payment summary, shipping fulfilment), `icon.png`,
  `icon@2x.png`, optional `item@2x.jpg`, SHA-256 `manifest.json`, and a detached CMS DER `signature`.
- `GET /v1/wallet/runs/:runID/archive` requires the caller's verified Bearer JWT and run ownership, so the
  `walletAuthToken` inside `order.json` is never downloadable unauthenticated. Apple Wallet's `webServiceURL`
  callbacks verify `Authorization: AppleOrder <token>` with `crypto.timingSafeEqual`.
- Push an empty `{}` APNs notification (`apns-topic: order.com.pressbuy.purchase`, 50-minute ES256 JWT cache, HTTP 410
  eviction) on every status update (`purchased`, `shipped`, `delivered`, `cancelled`).
- iOS `WalletOrderSaver`: check `FinanceStore.isDataAvailable(.orders)`, read
  `try await FinanceStore.shared.authorizationStatus()`, call `requestAuthorization()` when `.notDetermined`, call
  `FinanceStore.shared.saveOrder(signedArchive:)`, and fall back to writing the `.order` file to temp storage for
  QuickLook / Share Sheet when the managed entitlement is absent.

### 5.4 Dynamic Island Live Activity

- `< 3,800` UTF-8 bytes on every APNs payload; Unix-epoch Date coding; a `DynamicIslandWidthReader`
  (`@Environment(\.isDynamicIslandLimitedInWidth)`) so `compactTrailing` never returns `EmptyView()`; expanded height
  `<= 160 pt` (omit `.center`); `.supplementalActivityFamilies([.small])` with `.handGestureShortcut(.primaryAction)`
  on the Apple Watch `CancelOrderIntent`; memory-mapped `UIImage.preparingForDisplay()`. Extension stays under a
  30 MB memory budget.
- Threshold routing:
  - `landedTotalMinor <= profile.autoBuyUndoMaxMinor` (default A$40.00): push `.undoWindow` (6 s countdown, Cancel
    Order button, Review Order link). During those 6 s run only free read-only pre-warming (`/.well-known/ucp` probe,
    Shopify `.js` variant stock check, `orderIntentId` check); the billable Crossmint `POST /agent-checkouts` is held
    until t = 6.0 s ($0.00 Crossmint spend on cancelled presses).
  - `autoBuyUndoMaxMinor < landedTotalMinor <= instantConfirmMaxMinor` (default A$40.01 – A$250.00): push
    `.awaitingConfirm` (`apns-priority: 10` with `alert`), showing a 38x38 pt saliency-cropped thumbnail, item and
    vendor title (+ a local arbitrage hint if a domestic authorised stockist beats the captured store by >= A$15),
    stacked landed price + SIZE capsule, `.privacySensitive()` masked card and shipping micro-print
    (`Visa ••4242 · AusPost Locker · 3207`), **Confirm Buy** (`ConfirmOrderIntent`, requires authentication),
    **Review** (`Link` -> `pressbuy://runs/<runID>/detail`), **Cancel** (`CancelOrderIntent`, always allowed).
    Unconfirmed holds auto-expire after 90 s at $0.00.
  - `landedTotalMinor > instantConfirmMaxMinor`: push `.needsAction` (`escalationKind: spending_limit`).
- After Confirm Buy (or undo expiry) stream Crossmint's SSE `streamUrl` (normalise `\r\n`, ignore `: keep-alive`
  comments, survive malformed frames).
  - **Landed-cost drift circuit breaker**: when `interaction.kind === "payment"` arrives, compare Crossmint's live
    total with `lockedSku.landedTotalEstimatedMinor`. If live > `estimated * 1.05 + 300` (5% + $3.00) or above the
    user's cap, REFUSE automatic `orderIntentId` submission and escalate to `.needsAction`
    ("Price changed at checkout · Approve"). Auto-switch to `profile.zeroFxOrderIntentId` when settling in a foreign
    currency.
  - **Parcel Locker fallback**: if Crossmint reports PO Box / Parcel Locker rejection on `buyerProfileId` and
    `fallbackStreetBuyerProfileId` exists, retry with the street profile and update the subtitle.
  - **3DS**: on `interaction.kind === "three_ds"` or a 3DS `authorizationUrl`, push `.needsAction`
    (`escalationKind: three_ds`, `apns-priority: 10`) with "3DS verification required" / "Enter verification code to
    complete payment", a `3DS AUTH` pill and an **Enter Code** `Link` (`pressbuy://runs/<runID>/three-ds`) routed to
    `ThreeDSAndApprovalSheet` (`ASWebAuthenticationSession`, shared browser session, automatic `/reconcile` on
    `canceledLogin` and when `scenePhase` returns to `.active`).
- Foreground navigation from the island uses `Link`, never a `LiveActivityIntent` button.
- `BuyOnScreenItemIntent` and `ConfirmOrderIntent` must require device authentication (never `.alwaysAllowed`).
  `BuyOnScreenItemIntent` cleans up its Live Activity on every terminal path (Siri FB23079760).

### 5.5 Detailed order screen

Single source of truth: `GET /v1/runs/:runID/detail` plus SSE `GET /v1/runs/:runID/events`.
1. Hero thumbnail, phase badge, order number, brand, selected vendor, true landed total.
2. Active 3DS / price-drift / spending-limit banner when `phase == needsAction`.
3. Final Selected Configuration card: variations, vendor, masked card, shipping summary, itemised landed-cost
   breakdown (Goods FOB, Shipping, Duty, GST/VAT/Sales Tax, ABF IPC / DAFF / carrier clearance, price source, ETA).
4. Product variations (chips calling `PATCH /configuration` pre-checkout; locked indicator after).
5. Partitioned comparison: Authorised Domestic Stockists (delta badges, one-tap Select pre-checkout, optional "Open in
   Store App"); Domestic 3P Marketplace (local warranty notice); Cross-Border Imports (itemised import duty and tax,
   non-domestic warranty badge); Quarantined Listings (collapsed disclosure with the reason each was excluded).
6. Status and multi-step timeline.
7. 7h 50m tracking card (cycle #N, live countdown, Pause / Resume).
8. Apple Wallet card (Add / Synced in Apple Wallet).
9. In-app Cancel Order with a policy confirmation dialog.
10. Inline checkout disclosure + `LegalFinePrintSheet` with all five sections (text in `PressBuyLegalDisclosures`).

Home (`PressBuyHomeView`): order feed, regional / card / locker defaults, and a 4-action Shortcut and Automation guide.

### 5.6 Crossmint, prompt-injection firewall, App Store 3.1.1

- Never connect to `https://menta.crossmint.com/mcp`. Authenticate directly to Crossmint REST / SSE with `X-API-KEY` +
  `x-crossmint-user-id` (Crossmint third-party auth).
- `POST /agent-checkouts` sends `request: { startUrl: sku.canonicalCheckoutUrl, task }` and
  `constraints: { maxCost: { amount, currency } }` (never a `goal` field).
- `ensureBrowserProfileId`: on HTTP 409 (one browser profile per user) call `GET /browser-profiles` and reuse the id.
- On `browser_location_unsupported`, retry AU -> US while keeping the Australian `buyerProfileId`.
- DOM sanitiser (`scrapeUtils.ts`): strip `opacity:0`, `display:none`, `font-size:0`, off-screen elements, HTML
  comments and Unicode Tag characters (U+E0000..U+E007F) before any scraped text reaches a model; build Crossmint's
  `request.task` strictly from validated schema fields. Pre-fetch DNS / IP SSRF guard (block private CIDRs).
- App Store 3.1.1 gate: classify every candidate as `physical_or_out_of_app_service` or `digital_in_app_content` and
  reject the latter before checkout starts.
- `skuResolver.ts`: 4-tier progressive resolver (Tier 1 URL / JSON-LD / Shopify `.js`; Tier 2 GTIN / MPN catalogue
  lookup; Tier 3 visual search; Tier 4 model escalation) + 3.1.1 gate + Stage 3/4 ranking.

## S7. e2e.spec.ts scenarios (real PGlite SQL + runtime RSA PKCS#7 certificates)

1. Sub-A$40 Tier 1 URL -> 6 s `undoWindow` with speculative pre-warming -> Crossmint `request.task` +
   `constraints.maxCost` SSE + idempotent `orderIntentId` -> `purchased` -> 7h 50m window scheduled.
2. A$40–A$250 capture -> `awaitingConfirm` (cropped thumb, size, landed price, masked card and locker) ->
   `POST /v1/runs/:runID/confirm` -> `purchased`.
3. Instant cancel inside `undoWindow` and `awaitingConfirm` -> zero Crossmint starts ($0.00 fee) + mid-checkout cancel
   propagation.
4. Real-time 3DS after Confirm Buy -> SSE 3DS event -> `needsAction` (`three_ds`, "3DS verification required") ->
   `/reconcile` -> `purchased`.
5. Drift breaker (`crossmintTotalMinor > estimated * 1.05 + 300` pauses for approval, never a silent charge) + zero-FX
   `zeroFxOrderIntentId` auto-selection on USD / GBP checkout.
6. 7h 50m rollover (28,200,000 ms -> Gen 1 `end` -> 350 ms -> `pushToStartToken` Gen 2 `start` -> Gen 3) +
   `/live-window` pause / resume.
7. Wallet `.order` ZIP structure, SHA-256 `manifest.json`, valid detached PKCS#7 DER `signature`, 401 on an
   unauthenticated `/v1/wallet/runs/:runID/archive`, 201 / 200 `AppleOrder` device registration,
   `ordersModifiedSince`, Wallet APNs push on `shipped` / `cancelled`.
8. Detail (`GET /detail` + `PATCH /configuration` variant and vendor switch recalculating delta badges across all
   four buckets; locked once `ordering`).
9. URL-less gallery photo -> provider registry failover (PricesAPI 0cr/1cr -> SearchApi Lens + 0cr `google_resolve`
   -> Logimu Amazon AU) -> `canonicalCheckoutUrl` kept separate from `affiliateOutboundUrl`.
10. Direct `/.well-known/ucp` fast path when the merchant advertises UCP, falling back to Crossmint when absent.
11. Crossmint 409 browser-profile reuse, `browser_location_unsupported` AU -> US fallback, Parcel Locker -> street
    `buyerProfileId` fallback.
12. Prompt-injection DOM stripping (`opacity:0` / Unicode Tags ignored), 3.1.1 `digital_in_app_content` rejection,
    `< 3,800 B` APNs clamping, SSRF private-CIDR blocking.

## S8. Subtractive audit (start at 100, deduct per finding, log `file:line`)

- **-25 fatal**: any `Aside` identifier; any compiler error or failed test; `DisableOutwardActorInference` flag;
  `lazy var` on a Sendable class; `.alwaysAllowed` on `BuyOnScreenItemIntent` or `ConfirmOrderIntent`; backend calling
  `menta.crossmint.com/mcp`, Firecrawl `/extract` or Keepa for AU; unauthenticated wallet archive endpoint; affiliate
  URL passed to Crossmint `request.startUrl`; raw PAN / CVC / OTP in logs, DB or a model prompt; missing 3.1.1 gate;
  `LiveActivityIntent` button used where a foreground `Link` is required.
- **-15 high**: floating-point currency maths; greedy Apple MPN regex; "24 x 36" triggering a pack mismatch; missing
  single-interface multi-provider adapters; Crossmint payload using `goal` instead of `request.task` +
  `constraints.maxCost`; missing 28,200,000 ms scheduler; unsigned / invalid `.order` archive or missing FinanceKit
  `requestAuthorization()` + QuickLook fallback; missing 3DS island transition or drift breaker; missing Share
  extension (`shouldStripSystemChrome: false`); `VisualLookupCache` missing on the `EntityQuery`; non-SQL test store.
- **-10 medium**: a missing legal section; `Task.detached`; `UserDefaults` debounce instead of POSIX `flock`;
  `.complete` file protection instead of `.completeUntilFirstUserAuthentication`; missing Siri terminal cleanup;
  missing 409-safe profile, AU -> US fallback or locker -> street fallback; missing DOM sanitiser.
- **-5 polish**: missing `isDynamicIslandLimitedInWidth` bridge, `.supplementalActivityFamilies([.small])`, Watch
  `.handGestureShortcut`, `.privacySensitive()` on the island micro-print, or an APNs JWT cache outside 20–60 minutes.
