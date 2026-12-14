/**
 * PressBuy shared contracts.
 *
 * This file is the single source of truth for every JSON shape that crosses a boundary:
 * iOS <-> orchestrator, provider adapters -> pricing engine, pricing engine -> store.
 * The Swift mirror lives in ios/PressBuyCore/PressBuyModels.swift (same field names, camelCase).
 *
 * Money on the wire is always an integer number of minor units (cents / pence). Inside
 * backend/src/pricing all arithmetic is BigInt; values are converted to number only here.
 */

// ---------------------------------------------------------------------------
// Enumerations
// ---------------------------------------------------------------------------

export type Market = "US" | "GB" | "AU";
export type CurrencyCode = "USD" | "GBP" | "AUD";

export const MARKET_CURRENCY: Readonly<Record<Market, CurrencyCode>> = {
  US: "USD",
  GB: "GBP",
  AU: "AUD",
};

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
export type PartitionBucket = "domestic_authorized" | "domestic_3p" | "cross_border" | "quarantined";
export type PriceSource = "standard" | "discounted" | "verified_coupon" | "club_member";
export type GoodsClassification = "physical_or_out_of_app_service" | "digital_in_app_content";

export type Phase =
  | "scanning"
  | "awaitingConfirm"
  | "undoWindow"
  | "cancelling"
  | "ordering"
  | "needsAction"
  | "purchased"
  | "shipped"
  | "delivered"
  | "cancelled"
  | "failed";

export type EscalationKind =
  | "three_ds"
  | "spending_limit"
  | "price_drift"
  | "protected_input"
  | "disambiguate";

export type TriggerSource =
  | "action_button"
  | "share_sheet"
  | "visual_intelligence"
  | "in_app"
  | "bakeoff_replay";

export type CheckoutChannel = "ucp" | "crossmint" | "rye" | "evervault_passthrough" | "dry_run";

/** 7h 50m in milliseconds: the Live Activity rotation period. */
export const CHAIN_WINDOW_MS = 28_200_000;
export const CHAIN_WINDOW_SEC = 28_200;
/** Maximum UTF-8 size of any APNs payload we send. */
export const APNS_MAX_PAYLOAD_BYTES = 3_800;
export const WALLET_ORDER_TYPE_ID = "order.com.pressbuy.purchase";
export const URL_SCHEME = "pressbuy";

// ---------------------------------------------------------------------------
// Provider -> pricing: raw offers
// ---------------------------------------------------------------------------

/** One seller's listing as a catalog/visual-search provider returned it, before normalisation. */
export interface RawVendorOffer {
  readonly offerId: string;
  /** Adapter id from the provider registry, e.g. "pricesapi_io". */
  readonly providerId: string;
  readonly vendorName: string;
  /** Registrable merchant host, e.g. "jbhifi.com.au". */
  readonly vendorDomain: string;
  readonly sellerTier: SellerTier;
  /** ISO 3166-1 alpha-2 country the goods ship from. */
  readonly originCountry: string;
  readonly title: string;
  readonly brand: string | null;
  readonly gtin: string | null;
  readonly mpn: string | null;
  /** ISO 4217 currency of every *Minor field below. */
  readonly currency: string;
  readonly priceStandardMinor: number;
  readonly priceDiscountedMinor: number | null;
  readonly priceCouponVerifiedMinor: number | null;
  readonly priceClubMinor: number | null;
  readonly shippingMinor: number;
  readonly insuranceMinor: number;
  readonly shippingMode: ShippingMode;
  /** true = GST/VAT already in sticker, false = not, null = unknown (engine applies the regime default). */
  readonly taxIncludedInSticker: boolean | null;
  readonly ftaOriginClaimed: boolean;
  /** Parts-per-million duty rate override (50_000 = 5%), or null for the regime default. */
  readonly customDutyRatePpm: number | null;
  readonly taxCategory: TaxCategory;
  /** Condition the provider declared, if any; the title is analysed as well. */
  readonly declaredCondition: OfferCondition | null;
  readonly inStock: boolean;
  readonly estimatedDelivery: string;
  readonly productImageUrl: string | null;
  /** Clean, unwrapped HTTPS merchant PDP. The ONLY url ever given to UCP probes or Crossmint startUrl. */
  readonly canonicalCheckoutUrl: string;
  /** Affiliate / Button deep link, used only for the user-tapped "Open in Store App". */
  readonly affiliateOutboundUrl: string | null;
}

/** 1 unit of `currency` = ratesToUsdPpm[currency] / 1_000_000 USD. USD itself is 1_000_000. */
export interface FxTable {
  readonly ratesToUsdPpm: Readonly<Record<string, number>>;
  readonly source: string;
  readonly fetchedAtEpochSec: number;
}

export interface UsZipTaxRule {
  readonly zipPrefix: string;
  readonly ratePpm: number;
  readonly shippingTaxable: boolean;
  /** Apparel items priced strictly below this are exempt; 0 = all apparel exempt; null = apparel taxed. */
  readonly apparelExemptBelowMinor: number | null;
  /** true when the national fallback was used (emits US_TAX_ESTIMATED). */
  readonly estimated: boolean;
}

export interface PricingContext {
  readonly destMarket: Market;
  readonly postalCode: string;
  readonly includeClubPricing: boolean;
  /** Consumer card FX spread, ppm (20_000 = 2.0%). 0 when a zero-FX card is vaulted. */
  readonly cardFxSpreadPpm: number;
  readonly fx: FxTable;
  /** Live override from TaxJar / Avalara; the engine falls back to its built-in ZIP table. */
  readonly usTaxRuleOverride?: UsZipTaxRule | null;
}

export interface RankingContext extends PricingContext {
  readonly targetPackCount: number;
  readonly allowBundles: boolean;
  readonly allowNonNew: boolean;
  /** Offer the user captured / currently has selected; drives delta badges. */
  readonly selectedOfferId: string | null;
  /** Reference identity every offer must cohere with before it is merged into the table. */
  readonly referenceGtin14: string | null;
  readonly referenceBaseMpn: string | null;
}

export interface LandedCostLine {
  readonly key:
    | "goods"
    | "shipping"
    | "insurance"
    | "duty"
    | "tax"
    | "abf_ipc"
    | "daff_biosecurity"
    | "carrier_clearance";
  readonly label: string;
  readonly amountMinor: number;
  readonly display: string;
  /** true when the amount is already inside the sticker (shown for information, not added). */
  readonly includedInSticker: boolean;
}

/** Landed cost in the destination currency. */
export interface LandedCostBreakdown {
  readonly currency: CurrencyCode;
  readonly priceSourceUsed: PriceSource;
  readonly goodsFobMinor: number;
  readonly shippingMinor: number;
  readonly insuranceMinor: number;
  readonly customsDutyMinor: number;
  /** GST / VAT / US sales tax that is ADDED on top of the sticker (0 when included). */
  readonly taxMinor: number;
  /** GST / VAT contained in the sticker, for display ("GST 10%, included"). */
  readonly taxIncludedInStickerMinor: number;
  /** ABF IPC + DAFF. */
  readonly govFeesMinor: number;
  readonly carrierFeeMinor: number;
  readonly landedTotalBeforeCarrierFeeMinor: number;
  readonly landedTotalEstimatedMinor: number;
  readonly unitLandedCostMinor: number;
  readonly packCount: number;
  readonly taxRegimeApplied: string;
  readonly warnings: readonly string[];
  readonly lines: readonly LandedCostLine[];
}

export interface RankedOffer {
  readonly offer: RawVendorOffer;
  readonly bucket: PartitionBucket;
  readonly landed: LandedCostBreakdown;
  readonly gtin14: string | null;
  readonly baseMpn: string | null;
  readonly packCount: number;
  readonly isBundle: boolean;
  readonly detectedCondition: OfferCondition;
  readonly quarantineReasons: readonly string[];
}

export interface RankedOffers {
  readonly domesticAuthorized: readonly RankedOffer[];
  readonly domestic3p: readonly RankedOffer[];
  readonly crossBorder: readonly RankedOffer[];
  readonly quarantined: readonly RankedOffer[];
}

// ---------------------------------------------------------------------------
// Live Activity content state (mirrors PurchaseActivityAttributes.ContentState)
// ---------------------------------------------------------------------------

export interface ContentState {
  phase: Phase;
  title: string;
  subtitle: string;
  priceDisplay?: string;
  sizeDisplay?: string;
  paymentSummary?: string;
  shippingSummary?: string;
  /** Unix epoch seconds. */
  undoDeadline?: number;
  /** Unix epoch seconds. */
  chainWindowEndsAt?: number;
  escalationKind?: EscalationKind;
  approvalURL?: string;
}

export interface ActivityAttributesPayload {
  runID: string;
  chainGeneration: number;
  thumbnailFilename: string;
}

// ---------------------------------------------------------------------------
// API DTOs (iOS <-> orchestrator)
// ---------------------------------------------------------------------------

export interface ShoppingProfile {
  userId: string;
  countryCode: Market;
  currencyCode: CurrencyCode;
  postalCode: string;
  autoBuyUndoMaxMinor: number;
  instantConfirmMaxMinor: number;
  undoWindowSeconds: number;
  includeClubPricing: boolean;
  cardFxSpreadPpm: number;
  maskedPaymentSummary: string;
  shippingSummary: string;
  defaultSizes: Record<string, string>;
  hasBuyerProfile: boolean;
  hasFallbackStreetProfile: boolean;
  hasBrowserProfile: boolean;
  hasOrderIntent: boolean;
  hasZeroFxOrderIntent: boolean;
  /** Epoch seconds the user agreed to send captures to the AI vision provider; null = not agreed. */
  aiConsentAtEpochSec: number | null;
  /** true = checkout is simulated and no merchant or card is ever contacted. Default true. */
  dryRunCheckout: boolean;
}

export type ShoppingProfilePatch = Partial<
  Pick<
    ShoppingProfile,
    | "countryCode"
    | "postalCode"
    | "autoBuyUndoMaxMinor"
    | "instantConfirmMaxMinor"
    | "includeClubPricing"
    | "maskedPaymentSummary"
    | "shippingSummary"
    | "defaultSizes"
    | "dryRunCheckout"
  >
> & {
  aiConsent?: boolean;
  /** Set only by pay.pressbuy.app after Crossmint vaulting. Ids only, never card data. */
  buyerProfileId?: string | null;
  fallbackStreetBuyerProfileId?: string | null;
  browserProfileId?: string | null;
  activeOrderIntentId?: string | null;
  zeroFxOrderIntentId?: string | null;
};

export interface OcrBlock {
  text: string;
  /** Normalised 0..1, origin top-left. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptureRequest {
  runID: string;
  triggerSource: TriggerSource;
  thumbnailFilename: string;
  /** JPEG, longest side <= 1280 px, base64 (no data: prefix). Absent when only a URL was shared. */
  imageBase64?: string;
  screenshotAspectRatio?: number;
  /** Page URL when the share sheet or the front-most app supplied one (Tier 1). */
  sourceURL?: string;
  ocrBlocks?: OcrBlock[];
  gtins?: string[];
  /** Optional on-device model hint (never trusted for price). */
  onDeviceHint?: string;
}

export interface DisambiguationCandidate {
  id: string;
  index: number;
  title: string;
  fromPriceDisplay: string | null;
  /** Normalised 0..1 box in the screenshot, origin top-left. */
  x: number;
  y: number;
  width: number;
  height: number;
  goodsClassification: GoodsClassification;
}

export interface CaptureResponse {
  runID: string;
  contentState: ContentState;
  attributes: ActivityAttributesPayload;
  candidates: DisambiguationCandidate[];
}

export interface VendorPriceOffer {
  id: string;
  vendorName: string;
  vendorDomain: string;
  canonicalCheckoutUrl: string;
  affiliateOutboundUrl: string | null;
  originCountry: string;
  bucket: PartitionBucket;
  sellerTier: SellerTier;
  priceSourceUsed: PriceSource;
  itemPriceDisplay: string;
  shippingDisplay: string;
  taxAndDutyDisplay: string;
  landedTotalDisplay: string;
  landedTotalMinor: number;
  /** "Selected", "-A$24.00", "+A$12.00", "Quarantined". */
  deltaBadge: string;
  taxRegimeApplied: string;
  warnings: string[];
  quarantineReasons: string[];
  estimatedDelivery: string;
  inStock: boolean;
  isSelected: boolean;
  /** Which adapter found it (shown on the Bake-Off tab). */
  providerId: string;
  breakdownLines: LandedCostLine[];
}

export interface ProductVariationAxis {
  id: string;
  label: string;
  options: string[];
  selectedOption: string | null;
}

export interface OrderTimelineEvent {
  id: string;
  title: string;
  detail: string;
  timestampISO8601: string | null;
  state: "completed" | "current" | "upcoming" | "warning" | "cancelled";
}

export interface LoopholeWindowStatus {
  isPinnedActive: boolean;
  currentGeneration: number;
  cycleDurationSeconds: number;
  currentCycleStartedAtEpochSec: number;
  nextRenewalAtEpochSec: number;
}

export interface WalletOrderMeta {
  isEligible: boolean;
  orderTypeIdentifier: string;
  orderIdentifier: string;
  lastUpdatedEpochSec: number | null;
  /** false while the Order Type certificate is not configured; the app then shows why. */
  signingConfigured: boolean;
}

export interface ActionBanner {
  kind: EscalationKind;
  title: string;
  body: string;
  ctaLabel: string;
  /** pressbuy:// deep link or https approval URL. */
  ctaURL: string;
}

export interface OrderSummary {
  runID: string;
  phase: Phase;
  title: string;
  vendorName: string;
  priceDisplay: string;
  statusLine: string;
  thumbnailFilename: string;
  productImageURL: string | null;
  escalationKind: EscalationKind | null;
  createdAtEpochSec: number;
  livePinningEnabled: boolean;
  chainGeneration: number;
  chainWindowEndsAtEpochSec: number | null;
  undoDeadlineEpochSec: number | null;
  dryRun: boolean;
}

export interface OrderListResponse {
  orders: OrderSummary[];
}

export interface OrderDetailResponse {
  runID: string;
  phase: Phase;
  contentState: ContentState;
  productTitle: string;
  brandName: string;
  canonicalGTIN14: string | null;
  normalizedBaseMPN: string | null;
  thumbnailFilename: string;
  productImageURL: string | null;
  selectedVendorName: string;
  selectedVendorTierLabel: string;
  priceDisplay: string;
  landedTotalMinor: number;
  currencyCode: CurrencyCode;
  landedBreakdown: LandedCostBreakdown | null;
  maskedPaymentMethod: string;
  shippingDestinationSummary: string;
  orderConfirmationNumber: string | null;
  carrierName: string | null;
  trackingNumber: string | null;
  estimatedDelivery: string | null;
  canModifyOrSwitchVendor: boolean;
  canConfirm: boolean;
  canCancelInPressBuy: boolean;
  cancellationPolicyNote: string;
  actionBanner: ActionBanner | null;
  candidates: DisambiguationCandidate[];
  screenshotAspectRatio: number | null;
  variations: ProductVariationAxis[];
  vendorComparisons: VendorPriceOffer[];
  timeline: OrderTimelineEvent[];
  loopholeWindow: LoopholeWindowStatus;
  walletOrder: WalletOrderMeta;
  checkoutChannel: CheckoutChannel;
  dryRun: boolean;
  sealedSessionURL: string | null;
}

export interface ConfigurationPatch {
  /** axisId -> option. */
  variations?: Record<string, string>;
  selectedOfferId?: string;
}

export interface SelectCandidateRequest {
  /** null = "None of these" (run is cancelled at $0.00). */
  candidateId: string | null;
}

export interface LiveWindowRequest {
  enabled: boolean;
}

export interface LiveActivityTokenRequest {
  pushToStartToken?: string;
  runID?: string;
  activityPushToken?: string;
}

/** Only accepted for dry-run runs: lets a tester drive the timeline without a real merchant. */
export interface SimulateRequest {
  event: "three_ds" | "price_drift" | "shipped" | "delivered" | "rotate";
}

export interface ApiError {
  error: string;
  code: string;
}

// ---------------------------------------------------------------------------
// Pay site (web/) <-> orchestrator. Ids and masked summaries only, never card data.
// ---------------------------------------------------------------------------

export interface PayStatusResponse {
  /** false while CROSSMINT_API_KEY is not set on the orchestrator. */
  crossmintConfigured: boolean;
  profile: ShoppingProfile;
}

export interface PayBuyerProfileRequest {
  /** "locker" = Parcel Locker / PO Box address, "street" = the street fallback. */
  kind: "locker" | "street";
  fullName: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  region: string;
  postalCode: string;
  countryCode: Market;
}

export interface PayOrderIntentRequest {
  /** "domestic" = everyday card, "zero_fx" = the no-foreign-fee card used for foreign-currency checkouts. */
  kind: "domestic" | "zero_fx";
  /** Crossmint payment-method token id produced by Crossmint's hosted card form. */
  paymentMethodId: string;
  cardBrand: string;
  cardLast4: string;
  maxAmountMinor: number;
  currency: CurrencyCode;
}

// ---------------------------------------------------------------------------
// Bake-off
// ---------------------------------------------------------------------------

export type BakeoffStage = "vision" | "visual_search" | "price_feeds" | "fx_tax" | "checkout" | "deep_links";

/** One provider invocation recorded for scoring. */
export interface BakeoffProviderRun {
  id: string;
  /** The capture (checkout run) this invocation belongs to. */
  runID: string;
  stage: BakeoffStage;
  providerId: string;
  /** false = the deterministic offline stand-in answered (key missing). */
  live: boolean;
  ok: boolean;
  errorCode: string | null;
  latencyMs: number;
  /** Estimated cost of this call in millionths of a US dollar. */
  costMicroUsd: number;
  /** Product identity the provider resolved, normalised (gtin14 or base MPN or lower-cased title). */
  resolvedIdentity: string | null;
  /** Lowest landed total this provider's offers produced, dest currency minor units. */
  bestLandedTotalMinor: number | null;
  offerCount: number;
  createdAtEpochSec: number;
}

export interface BakeoffProviderStat {
  providerId: string;
  displayName: string;
  stage: BakeoffStage;
  live: boolean;
  /** Env var names still missing for this provider to go live. */
  missingEnv: string[];
  runs: number;
  /** Share of captures where it agreed with the consensus identity, ppm. null = no data. */
  matchRatePpm: number | null;
  medianLatencyMs: number | null;
  costPer1kMicroUsd: number | null;
  failureRatePpm: number | null;
  /** Share of captures whose estimated landed total was within tolerance of the checkout total, ppm. */
  priceAccuracyRatePpm: number | null;
  /** Catalogue list price per 1,000 calls from the provider's public pricing, for reference. */
  listPricePer1kDisplay: string;
}

export interface BakeoffLastCapture {
  runID: string;
  title: string;
  thumbnailFilename: string;
  productImageURL: string | null;
  agreed: number;
  total: number;
  priceWithinToleranceCount: number;
}

export interface BakeoffSummaryResponse {
  stage: BakeoffStage;
  captureCount: number;
  leader: BakeoffProviderStat | null;
  providers: BakeoffProviderStat[];
  lastCapture: BakeoffLastCapture | null;
  liveCount: number;
  offlineCount: number;
}

export interface BakeoffReplayRequest {
  limit: number;
}

export interface BakeoffReplayResponse {
  replayedCaptures: number;
  providerRunsRecorded: number;
}
