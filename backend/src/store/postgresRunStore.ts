/**
 * Postgres-backed RunStore over SqlExecutor (see docs/BACKEND_ARCH.md).
 * Every statement uses exactly one `$1::jsonb` bind, returns rows, and phase
 * changes are single compare-and-set UPDATEs guarded by the current phase.
 * Money columns are integer minor units; no payment credentials are stored.
 */
import type {
  BakeoffProviderRun,
  BakeoffProviderStat,
  BakeoffStage,
  BakeoffSummaryResponse,
  CheckoutChannel,
  ConfigurationPatch,
  CurrencyCode,
  EscalationKind,
  LandedCostBreakdown,
  Market,
  OrderDetailResponse,
  OrderSummary,
  OrderTimelineEvent,
  Phase,
  ShoppingProfile,
  ShoppingProfilePatch,
  TriggerSource,
} from "../types/contracts";
import { CHAIN_WINDOW_SEC, WALLET_ORDER_TYPE_ID } from "../types/contracts";
import type { Clock, JsonObject, JsonValue, SqlExecutor } from "../types/ports";
import { systemClock } from "../types/ports";
import { asJsonValue, asRecord, asStringArray, toNumber } from "./executors";

// Re-exported so callers do not need a second import for the window length.
export { CHAIN_WINDOW_SEC };

type Row = Record<string, unknown>;

function str(value: unknown): string {
  return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
}
function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
function num(value: unknown, fallback = 0): number {
  return toNumber(value) ?? fallback;
}
function bool(value: unknown): boolean {
  return value === true;
}
function jsonRecord(value: unknown): Record<string, unknown> {
  return asRecord(value);
}
function jsonArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function toJson(value: unknown): JsonValue {
  return asJsonValue(value);
}
function sizesFrom(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(jsonRecord(value))) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

export interface CheckoutRunRecord {
  runID: string;
  userID: string;
  triggerSource: string;
  thumbnailFilename: string;
  phase: Phase;
  brandName: string;
  gtin14: string | null;
  baseMpn: string | null;
  taxCategory: string;
  title: string;
  subtitle: string;
  priceDisplay: string | null;
  sizeDisplay: string | null;
  paymentSummary: string | null;
  shippingSummary: string | null;
  chainGeneration: number;
  livePinningEnabled: boolean;
  activityStartedAtMs: number;
  chainWindowEndsAtEpochSec: number | null;
  activityPushToken: string | null;
  undoDeadlineEpochSec: number | null;
  lockedSku: JsonValue;
  landedBreakdown: LandedCostBreakdown | null;
  candidates: JsonValue;
  screenshotAspectRatio: number | null;
  checkoutChannel: string;
  crossmintRunID: string | null;
  crossmintStreamURL: string | null;
  escalationKind: EscalationKind | null;
  sealedSessionURL: string | null;
  orderConfirmationNumber: string | null;
  carrierName: string | null;
  trackingNumber: string | null;
  estimatedDelivery: string | null;
  cancellationPolicyNote: string;
  walletAuthToken: string;
  dryRun: boolean;
  productImageURL: string | null;
  crossmintTotalMinor: number | null;
  currencyCode: string | null;
  landedTotalMinor: number | null;
  selectedOfferID: string | null;
  awaitingConfirmDeadlineEpochSec: number | null;
  capture: JsonValue;
  walletUpdatedAtEpochSec: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface CreateRunInput {
  readonly runID: string;
  readonly userID: string;
  readonly walletAuthToken: string;
  readonly triggerSource?: TriggerSource | string;
  readonly thumbnailFilename?: string;
  readonly phase?: Phase;
  readonly brandName?: string;
  readonly gtin14?: string | null;
  readonly baseMpn?: string | null;
  readonly taxCategory?: string;
  readonly title?: string;
  readonly subtitle?: string;
  readonly priceDisplay?: string | null;
  readonly sizeDisplay?: string | null;
  readonly paymentSummary?: string | null;
  readonly shippingSummary?: string | null;
  readonly chainGeneration?: number;
  readonly livePinningEnabled?: boolean;
  readonly activityPushToken?: string | null;
  readonly undoDeadlineEpochSec?: number | null;
  readonly lockedSku?: JsonValue;
  readonly landedBreakdown?: LandedCostBreakdown | null;
  readonly candidates?: JsonValue;
  readonly screenshotAspectRatio?: number | null;
  readonly checkoutChannel?: CheckoutChannel | string;
  readonly crossmintRunID?: string | null;
  readonly crossmintStreamURL?: string | null;
  readonly escalationKind?: EscalationKind | null;
  readonly sealedSessionURL?: string | null;
  readonly orderConfirmationNumber?: string | null;
  readonly carrierName?: string | null;
  readonly trackingNumber?: string | null;
  readonly estimatedDelivery?: string | null;
  readonly cancellationPolicyNote?: string;
  readonly dryRun?: boolean;
  readonly productImageURL?: string | null;
  readonly crossmintTotalMinor?: number | null;
  readonly currencyCode?: string | null;
  readonly landedTotalMinor?: number | null;
  readonly selectedOfferID?: string | null;
  readonly awaitingConfirmDeadlineEpochSec?: number | null;
  readonly capture?: JsonValue;
  readonly walletUpdatedAtEpochSec?: number | null;
  readonly chainWindowEndsAtEpochSec?: number | null;
  readonly activityStartedAtMs?: number;
  readonly createdAtMs?: number;
  readonly updatedAtMs?: number;
}

export interface PhaseTransitionPatch {
  readonly escalationKind?: EscalationKind | null;
  readonly undoDeadlineEpochSec?: number | null;
  readonly awaitingConfirmDeadlineEpochSec?: number | null;
  readonly crossmintRunID?: string | null;
  readonly crossmintStreamURL?: string | null;
  readonly crossmintTotalMinor?: number | null;
  readonly orderConfirmationNumber?: string | null;
  readonly carrierName?: string | null;
  readonly trackingNumber?: string | null;
  readonly estimatedDelivery?: string | null;
  readonly selectedOfferID?: string | null;
  readonly landedTotalMinor?: number | null;
  readonly currencyCode?: string | null;
  readonly lockedSku?: JsonValue;
  readonly landedBreakdown?: LandedCostBreakdown | null;
  readonly sealedSessionURL?: string | null;
  readonly priceDisplay?: string | null;
  readonly title?: string;
  readonly subtitle?: string;
  readonly walletUpdatedAtEpochSec?: number | null;
  readonly chainWindowEndsAtEpochSec?: number | null;
  readonly activityPushToken?: string | null;
}

export interface PhaseTransition {
  readonly userID: string;
  readonly runID: string;
  readonly fromPhases: readonly Phase[];
  readonly toPhase: Phase;
  readonly patch?: PhaseTransitionPatch;
  readonly expectedChainGeneration?: number;
}

export interface StoredOfferInput {
  readonly offerID: string;
  readonly partitionBucket: string;
  readonly sellerTier: string;
  readonly vendorName: string;
  readonly canonicalCheckoutUrl: string;
  readonly affiliateOutboundUrl?: string | null;
  readonly originCountry?: string;
  readonly currencyCode?: string;
  readonly priceSourceUsed?: string;
  readonly itemFobMinor: number;
  readonly shippingMinor?: number;
  readonly customsDutyMinor?: number;
  readonly taxGstVatMinor?: number;
  readonly govFeesMinor?: number;
  readonly carrierFeeMinor?: number;
  readonly landedTotalMinor: number;
  readonly unitLandedMinor: number;
  readonly itemPriceDisplay: string;
  readonly shippingDisplay: string;
  readonly taxAndDutyDisplay: string;
  readonly landedTotalDisplay: string;
  readonly deltaBadge: string;
  readonly taxRegimeApplied: string;
  readonly warnings?: readonly string[];
  readonly quarantineReasons?: readonly string[];
  readonly estimatedDelivery: string;
  readonly inStock?: boolean;
  readonly isSelected?: boolean;
  readonly providerId?: string;
  readonly vendorDomain?: string;
  readonly breakdownLines?: JsonValue;
  readonly rawOffer?: JsonValue;
}

export interface StoredOfferRecord extends StoredOfferInput {
  readonly runID: string;
}

export interface TimelineEventInput {
  readonly stepKey: string;
  readonly title: string;
  readonly detail: string;
  readonly state: OrderTimelineEvent["state"];
}

export interface VariationAxisInput {
  readonly axisId: string;
  readonly label: string;
  readonly options: readonly string[];
  readonly selectedOption?: string | null;
  readonly sortOrder?: number;
}

export interface RotationState {
  readonly runID: string;
  readonly chainGeneration: number;
  readonly cycleStartedAtEpochSec: number;
  readonly chainWindowEndsAtEpochSec: number | null;
  readonly livePinningEnabled: boolean;
  readonly activityPushToken: string | null;
  readonly phase: Phase;
}

export interface WalletOrderRecord {
  readonly runID: string;
  readonly userID: string;
  readonly orderTypeIdentifier: string;
  readonly walletAuthToken: string;
  readonly phase: string;
  readonly walletUpdatedAtEpochSec: number | null;
  readonly updatedAtMs: number;
}

export interface WalletDeviceRegistration {
  readonly deviceLibraryIdentifier: string;
  readonly orderTypeIdentifier: string;
  readonly orderIdentifier: string;
  readonly pushToken: string;
  readonly registeredAtIso: string | null;
}

export interface PaymentClaim {
  readonly userID?: string;
  readonly runID?: string | null;
  readonly crossmintRunID: string;
  readonly interactionRequestID: string;
  readonly paymentMessageID?: string | null;
  readonly orderIntentRef?: string | null;
}

export interface PaymentClaimResult {
  readonly claimed: boolean;
  readonly idempotencyKey: string;
  readonly paymentMessageID: string | null;
}

export interface BakeoffRecordInput extends BakeoffProviderRun {
  readonly offers?: JsonValue;
}

export interface BakeoffStageSummary {
  readonly stage: BakeoffStage;
  readonly captureCount: number;
  readonly providers: BakeoffProviderStat[];
  readonly lastCapture: BakeoffSummaryResponse["lastCapture"];
  readonly liveCount: number;
  readonly offlineCount: number;
}

// ---------------------------------------------------------------------------
// Narrow ports other workstreams code against
// ---------------------------------------------------------------------------

export interface RotationStore {
  getRotationState(runID: string, userID?: string): Promise<RotationState | null>;
  advanceRotation(args: {
    userID: string;
    runID: string;
    expectedGeneration: number;
    nextCycleStartedAtEpochSec: number;
    nextChainWindowEndsAtEpochSec: number;
  }): Promise<RotationState | null>;
  setLivePinningEnabled(userID: string, runID: string, enabled: boolean): Promise<CheckoutRunRecord | null>;
  listRunsDueForRotation(nowEpochSec: number, limit?: number): Promise<RotationState[]>;
}

export interface WalletOrderStore {
  getWalletOrder(runID: string): Promise<WalletOrderRecord | null>;
  getWalletOrderForUser(userID: string, runID: string): Promise<WalletOrderRecord | null>;
  touchWalletOrder(runID: string, atEpochSec: number): Promise<WalletOrderRecord | null>;
  registerWalletDevice(args: {
    deviceLibraryIdentifier: string;
    orderTypeIdentifier: string;
    orderIdentifier: string;
    pushToken: string;
  }): Promise<{ readonly created: boolean; readonly registration: WalletDeviceRegistration }>;
  unregisterWalletDevice(args: {
    deviceLibraryIdentifier: string;
    orderTypeIdentifier: string;
    orderIdentifier: string;
  }): Promise<boolean>;
  getWalletPushTokens(runID: string): Promise<string[]>;
  listWalletRegistrationsForDevice(
    deviceLibraryIdentifier: string,
    orderTypeIdentifier: string,
    modifiedSinceEpochSec?: number | null,
  ): Promise<WalletDeviceRegistration[]>;
}

export interface PaymentIdempotencyStore {
  claimPayment(args: PaymentClaim): Promise<PaymentClaimResult>;
  getPaymentClaim(crossmintRunID: string, interactionRequestID: string): Promise<PaymentClaimResult | null>;
  recordPaymentMessage(args: {
    crossmintRunID: string;
    interactionRequestID: string;
    paymentMessageID: string;
  }): Promise<{ readonly recorded: boolean; readonly paymentMessageID: string }>;
  hasPaymentMessage(crossmintRunID: string, interactionRequestID: string): Promise<boolean>;
}

export const PRE_TERMINAL_PHASES: readonly Phase[] = [
  "scanning",
  "awaitingConfirm",
  "undoWindow",
  "cancelling",
  "ordering",
  "needsAction",
  "purchased",
  "shipped",
];
export const TERMINAL_PHASES: readonly Phase[] = ["delivered", "cancelled", "failed"];
export const LOCKED_CONFIGURATION_PHASES: readonly Phase[] = [
  "ordering",
  "needsAction",
  "purchased",
  "shipped",
  "delivered",
  "cancelled",
  "failed",
  "cancelling",
];
export const AWAITING_CONFIRM_HOLD_SECONDS = 90;

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

function profileFromRow(row: Row): ShoppingProfile {
  return {
    userId: str(row["user_id"]),
    countryCode: str(row["country_code"]) as Market,
    currencyCode: str(row["currency_code"]) as CurrencyCode,
    postalCode: str(row["postal_code"]),
    autoBuyUndoMaxMinor: num(row["auto_buy_undo_max_minor"], 4000),
    instantConfirmMaxMinor: num(row["instant_confirm_max_minor"], 25000),
    undoWindowSeconds: num(row["undo_window_seconds"], 6),
    includeClubPricing: bool(row["include_club_pricing"]),
    cardFxSpreadPpm: num(row["card_fx_spread_ppm"], 20000),
    maskedPaymentSummary: str(row["masked_payment_summary"]),
    shippingSummary: str(row["shipping_summary"]),
    defaultSizes: sizesFrom(row["default_sizes_json"]),
    hasBuyerProfile: strOrNull(row["buyer_profile_id"]) !== null,
    hasFallbackStreetProfile: strOrNull(row["fallback_street_buyer_profile_id"]) !== null,
    hasBrowserProfile: strOrNull(row["browser_profile_id"]) !== null,
    hasOrderIntent: strOrNull(row["active_order_intent_id"]) !== null,
    hasZeroFxOrderIntent: strOrNull(row["zero_fx_order_intent_id"]) !== null,
    aiConsentAtEpochSec: toNumber(row["ai_consent_at_epoch_sec"]),
    dryRunCheckout: row["dry_run_checkout"] === null || row["dry_run_checkout"] === undefined ? true : bool(row["dry_run_checkout"]),
  };
}

function nullableNum(value: unknown): number | null {
  return toNumber(value);
}

function runFromRow(row: Row): CheckoutRunRecord {
  const breakdownRaw = row["landed_breakdown_json"];
  return {
    runID: str(row["run_id"]),
    userID: str(row["user_id"]),
    triggerSource: str(row["trigger_source"]),
    thumbnailFilename: str(row["thumbnail_filename"]),
    phase: str(row["phase"]) as Phase,
    brandName: str(row["brand_name"]),
    gtin14: strOrNull(row["gtin14"]),
    baseMpn: strOrNull(row["base_mpn"]),
    taxCategory: str(row["tax_category"]),
    title: str(row["title"]),
    subtitle: str(row["subtitle"]),
    priceDisplay: strOrNull(row["price_display"]),
    sizeDisplay: strOrNull(row["size_display"]),
    paymentSummary: strOrNull(row["payment_summary"]),
    shippingSummary: strOrNull(row["shipping_summary"]),
    chainGeneration: num(row["chain_generation"], 1),
    livePinningEnabled: bool(row["live_pinning_enabled"]),
    activityStartedAtMs: num(row["activity_started_at_ms"]),
    chainWindowEndsAtEpochSec: nullableNum(row["chain_window_ends_at_epoch_sec"]),
    activityPushToken: strOrNull(row["activity_push_token"]),
    undoDeadlineEpochSec: nullableNum(row["undo_deadline_epoch_sec"]),
    lockedSku: toJson(row["locked_sku_json"] ?? null),
    landedBreakdown: breakdownRaw === null || breakdownRaw === undefined ? null : (breakdownRaw as LandedCostBreakdown),
    candidates: toJson(row["candidates_json"] ?? []),
    screenshotAspectRatio: nullableNum(row["screenshot_aspect_ratio"]),
    checkoutChannel: str(row["checkoutChannel"] ?? row["checkout_channel"]),
    crossmintRunID: strOrNull(row["crossmint_run_id"]),
    crossmintStreamURL: strOrNull(row["crossmint_stream_url"]),
    escalationKind: (strOrNull(row["escalation_kind"]) as EscalationKind | null),
    sealedSessionURL: strOrNull(row["sealed_session_url_vault"]),
    orderConfirmationNumber: strOrNull(row["order_confirmation_number"]),
    carrierName: strOrNull(row["carrier_name"]),
    trackingNumber: strOrNull(row["tracking_number"]),
    estimatedDelivery: strOrNull(row["estimated_delivery"]),
    cancellationPolicyNote: str(row["cancellation_policy_note"]),
    walletAuthToken: str(row["wallet_auth_token"]),
    dryRun: row["dry_run"] === null || row["dry_run"] === undefined ? true : bool(row["dry_run"]),
    productImageURL: strOrNull(row["product_image_url"]),
    crossmintTotalMinor: nullableNum(row["crossmint_total_minor"]),
    currencyCode: strOrNull(row["currency_code"]),
    landedTotalMinor: nullableNum(row["landed_total_minor"]),
    selectedOfferID: strOrNull(row["selected_offer_id"]),
    awaitingConfirmDeadlineEpochSec: nullableNum(row["awaiting_confirm_deadline_epoch_sec"]),
    capture: toJson(row["capture_json"] ?? null),
    walletUpdatedAtEpochSec: nullableNum(row["wallet_updated_at_epoch_sec"]),
    createdAtMs: num(row["created_at_ms"]),
    updatedAtMs: num(row["updated_at_ms"]),
  };
}

function rotationFromRow(row: Row): RotationState {
  return {
    runID: str(row["run_id"]),
    chainGeneration: num(row["chain_generation"], 1),
    cycleStartedAtEpochSec: Math.floor(num(row["activity_started_at_ms"]) / 1000),
    chainWindowEndsAtEpochSec: nullableNum(row["chain_window_ends_at_epoch_sec"]),
    livePinningEnabled: bool(row["live_pinning_enabled"]),
    activityPushToken: strOrNull(row["activity_push_token"]),
    phase: str(row["phase"]) as Phase,
  };
}

function offerFromRow(row: Row): StoredOfferRecord {
  return {
    runID: str(row["run_id"]),
    offerID: str(row["offer_id"]),
    partitionBucket: str(row["partition_bucket"]),
    sellerTier: str(row["seller_tier"]),
    vendorName: str(row["vendor_name"]),
    canonicalCheckoutUrl: str(row["canonical_checkout_url"]),
    affiliateOutboundUrl: strOrNull(row["affiliate_outbound_url"]),
    originCountry: str(row["origin_country"]),
    currencyCode: str(row["currency_code"]),
    priceSourceUsed: str(row["price_source_used"]),
    itemFobMinor: num(row["item_fob_minor"]),
    shippingMinor: num(row["shipping_minor"]),
    customsDutyMinor: num(row["customs_duty_minor"]),
    taxGstVatMinor: num(row["tax_gst_vat_minor"]),
    govFeesMinor: num(row["gov_fees_minor"]),
    carrierFeeMinor: num(row["carrier_fee_minor"]),
    landedTotalMinor: num(row["landed_total_minor"]),
    unitLandedMinor: num(row["unit_landed_minor"]),
    itemPriceDisplay: str(row["item_price_display"]),
    shippingDisplay: str(row["shipping_display"]),
    taxAndDutyDisplay: str(row["tax_and_duty_display"]),
    landedTotalDisplay: str(row["landed_total_display"]),
    deltaBadge: str(row["delta_badge"]),
    taxRegimeApplied: str(row["tax_regime_applied"]),
    warnings: asStringArray(row["warnings_json"]),
    quarantineReasons: asStringArray(row["quarantine_reasons_json"]),
    estimatedDelivery: str(row["estimated_delivery"]),
    inStock: bool(row["in_stock"]),
    isSelected: bool(row["is_selected"]),
    providerId: str(row["provider_id"]),
    vendorDomain: str(row["vendor_domain"]),
    breakdownLines: toJson(row["breakdown_lines_json"] ?? []),
    rawOffer: toJson(row["raw_offer_json"] ?? null),
  };
}

function timelineFromRow(row: Row): OrderTimelineEvent {
  const occurred = row["occurred_at"];
  let ts: string | null = null;
  if (occurred instanceof Date) ts = occurred.toISOString();
  else if (typeof occurred === "string") ts = occurred;
  else if (typeof occurred === "number") ts = new Date(occurred).toISOString();
  return {
    id: str(row["event_id"]),
    title: str(row["title"]),
    detail: str(row["detail"]),
    timestampISO8601: ts,
    state: str(row["state"]) as OrderTimelineEvent["state"],
  };
}

function registrationFromRow(row: Row): WalletDeviceRegistration {
  const reg = row["registered_at"];
  let iso: string | null = null;
  if (reg instanceof Date) iso = reg.toISOString();
  else if (typeof reg === "string") iso = reg;
  return {
    deviceLibraryIdentifier: str(row["device_library_identifier"]),
    orderTypeIdentifier: str(row["order_type_identifier"]),
    orderIdentifier: str(row["order_identifier"]),
    pushToken: str(row["push_token"]),
    registeredAtIso: iso,
  };
}

const RUN_SELECT = `SELECT * FROM checkout_runs`;

interface PatchField {
  readonly column: string;
  readonly key: string;
  readonly cast: string;
}

const TRANSITION_FIELDS: readonly PatchField[] = [
  { column: "escalation_kind", key: "escalationKind", cast: "text" },
  { column: "undo_deadline_epoch_sec", key: "undoDeadlineEpochSec", cast: "bigint" },
  { column: "awaiting_confirm_deadline_epoch_sec", key: "awaitingConfirmDeadlineEpochSec", cast: "bigint" },
  { column: "crossmint_run_id", key: "crossmintRunID", cast: "text" },
  { column: "crossmint_stream_url", key: "crossmintStreamURL", cast: "text" },
  { column: "crossmint_total_minor", key: "crossmintTotalMinor", cast: "integer" },
  { column: "order_confirmation_number", key: "orderConfirmationNumber", cast: "text" },
  { column: "carrier_name", key: "carrierName", cast: "text" },
  { column: "tracking_number", key: "trackingNumber", cast: "text" },
  { column: "estimated_delivery", key: "estimatedDelivery", cast: "text" },
  { column: "selected_offer_id", key: "selectedOfferID", cast: "text" },
  { column: "landed_total_minor", key: "landedTotalMinor", cast: "integer" },
  { column: "currency_code", key: "currencyCode", cast: "text" },
  { column: "sealed_session_url_vault", key: "sealedSessionURL", cast: "text" },
  { column: "price_display", key: "priceDisplay", cast: "text" },
  { column: "title", key: "title", cast: "text" },
  { column: "subtitle", key: "subtitle", cast: "text" },
  { column: "wallet_updated_at_epoch_sec", key: "walletUpdatedAtEpochSec", cast: "bigint" },
  { column: "chain_window_ends_at_epoch_sec", key: "chainWindowEndsAtEpochSec", cast: "bigint" },
  { column: "activity_push_token", key: "activityPushToken", cast: "text" },
];

function patchValue(patch: PhaseTransitionPatch, key: string): JsonValue {
  const rec = patch as unknown as Record<string, unknown>;
  const v = rec[key];
  if (v === undefined) return null;
  return toJson(v);
}

// ---------------------------------------------------------------------------
// RunStore
// ---------------------------------------------------------------------------

export class PostgresRunStore implements RotationStore, WalletOrderStore, PaymentIdempotencyStore {
  readonly #sql: SqlExecutor;
  readonly #clock: Clock;

  constructor(sql: SqlExecutor, clock: Clock = systemClock) {
    this.#sql = sql;
    this.#clock = clock;
  }

  // ---- profiles ----

  async getOrCreateProfile(userID: string): Promise<ShoppingProfile> {
    const rows = await this.#sql.query<Row>(
      `INSERT INTO user_shopping_profiles (user_id) VALUES (($1::jsonb->>'userID'))
       ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
       RETURNING *`,
      { userID },
    );
    const row = rows[0];
    if (row === undefined) throw new Error("profile_upsert_returned_no_row");
    return profileFromRow(row);
  }

  async getProfile(userID: string): Promise<ShoppingProfile | null> {
    const rows = await this.#sql.query<Row>(
      `SELECT * FROM user_shopping_profiles WHERE user_id = ($1::jsonb->>'userID')`,
      { userID },
    );
    const row = rows[0];
    return row === undefined ? null : profileFromRow(row);
  }

  async patchProfile(userID: string, patch: ShoppingProfilePatch): Promise<ShoppingProfile | null> {
    const params: JsonObject = { userID };
    if (patch.countryCode !== undefined) params["countryCode"] = patch.countryCode;
    if (patch.postalCode !== undefined) params["postalCode"] = patch.postalCode;
    if (patch.autoBuyUndoMaxMinor !== undefined) params["autoBuyUndoMaxMinor"] = patch.autoBuyUndoMaxMinor;
    if (patch.instantConfirmMaxMinor !== undefined) params["instantConfirmMaxMinor"] = patch.instantConfirmMaxMinor;
    if (patch.includeClubPricing !== undefined) params["includeClubPricing"] = patch.includeClubPricing;
    if (patch.maskedPaymentSummary !== undefined) params["maskedPaymentSummary"] = patch.maskedPaymentSummary;
    if (patch.shippingSummary !== undefined) params["shippingSummary"] = patch.shippingSummary;
    if (patch.defaultSizes !== undefined) params["defaultSizes"] = toJson(patch.defaultSizes);
    if (patch.dryRunCheckout !== undefined) params["dryRunCheckout"] = patch.dryRunCheckout;
    if (patch.aiConsent !== undefined) params["aiConsent"] = patch.aiConsent;
    if (patch.buyerProfileId !== undefined) params["buyerProfileId"] = patch.buyerProfileId;
    if (patch.fallbackStreetBuyerProfileId !== undefined) params["fallbackStreetBuyerProfileId"] = patch.fallbackStreetBuyerProfileId;
    if (patch.browserProfileId !== undefined) params["browserProfileId"] = patch.browserProfileId;
    if (patch.activeOrderIntentId !== undefined) params["activeOrderIntentId"] = patch.activeOrderIntentId;
    if (patch.zeroFxOrderIntentId !== undefined) params["zeroFxOrderIntentId"] = patch.zeroFxOrderIntentId;
    params["consentNowSec"] = Math.floor(this.#clock.nowMs() / 1000);
    const rows = await this.#sql.query<Row>(
      `INSERT INTO user_shopping_profiles (user_id) VALUES (($1::jsonb->>'userID'))
       ON CONFLICT (user_id) DO UPDATE SET
         country_code = CASE WHEN ($1::jsonb ? 'countryCode') THEN ($1::jsonb->>'countryCode') ELSE user_shopping_profiles.country_code END,
         currency_code = CASE WHEN ($1::jsonb ? 'countryCode') THEN (CASE ($1::jsonb->>'countryCode') WHEN 'US' THEN 'USD' WHEN 'GB' THEN 'GBP' ELSE 'AUD' END) ELSE user_shopping_profiles.currency_code END,
         postal_code = CASE WHEN ($1::jsonb ? 'postalCode') THEN ($1::jsonb->>'postalCode') ELSE user_shopping_profiles.postal_code END,
         auto_buy_undo_max_minor = CASE WHEN ($1::jsonb ? 'autoBuyUndoMaxMinor') THEN (($1::jsonb->>'autoBuyUndoMaxMinor')::integer) ELSE user_shopping_profiles.auto_buy_undo_max_minor END,
         instant_confirm_max_minor = CASE WHEN ($1::jsonb ? 'instantConfirmMaxMinor') THEN (($1::jsonb->>'instantConfirmMaxMinor')::integer) ELSE user_shopping_profiles.instant_confirm_max_minor END,
         include_club_pricing = CASE WHEN ($1::jsonb ? 'includeClubPricing') THEN (($1::jsonb->>'includeClubPricing')::boolean) ELSE user_shopping_profiles.include_club_pricing END,
         masked_payment_summary = CASE WHEN ($1::jsonb ? 'maskedPaymentSummary') THEN ($1::jsonb->>'maskedPaymentSummary') ELSE user_shopping_profiles.masked_payment_summary END,
         shipping_summary = CASE WHEN ($1::jsonb ? 'shippingSummary') THEN ($1::jsonb->>'shippingSummary') ELSE user_shopping_profiles.shipping_summary END,
         default_sizes_json = CASE WHEN ($1::jsonb ? 'defaultSizes') THEN ($1::jsonb->'defaultSizes') ELSE user_shopping_profiles.default_sizes_json END,
         dry_run_checkout = CASE WHEN ($1::jsonb ? 'dryRunCheckout') THEN (($1::jsonb->>'dryRunCheckout')::boolean) ELSE user_shopping_profiles.dry_run_checkout END,
         ai_consent_at_epoch_sec = CASE WHEN ($1::jsonb ? 'aiConsent') THEN (CASE WHEN (($1::jsonb->>'aiConsent')::boolean) THEN (($1::jsonb->>'consentNowSec')::bigint) ELSE NULL END) ELSE user_shopping_profiles.ai_consent_at_epoch_sec END,
         buyer_profile_id = CASE WHEN ($1::jsonb ? 'buyerProfileId') THEN ($1::jsonb->>'buyerProfileId') ELSE user_shopping_profiles.buyer_profile_id END,
         fallback_street_buyer_profile_id = CASE WHEN ($1::jsonb ? 'fallbackStreetBuyerProfileId') THEN ($1::jsonb->>'fallbackStreetBuyerProfileId') ELSE user_shopping_profiles.fallback_street_buyer_profile_id END,
         browser_profile_id = CASE WHEN ($1::jsonb ? 'browserProfileId') THEN ($1::jsonb->>'browserProfileId') ELSE user_shopping_profiles.browser_profile_id END,
         active_order_intent_id = CASE WHEN ($1::jsonb ? 'activeOrderIntentId') THEN ($1::jsonb->>'activeOrderIntentId') ELSE user_shopping_profiles.active_order_intent_id END,
         zero_fx_order_intent_id = CASE WHEN ($1::jsonb ? 'zeroFxOrderIntentId') THEN ($1::jsonb->>'zeroFxOrderIntentId') ELSE user_shopping_profiles.zero_fx_order_intent_id END,
         updated_at = NOW()
       RETURNING *`,
      params,
    );
    const row = rows[0];
    return row === undefined ? null : profileFromRow(row);
  }

  async setAiConsent(userID: string, granted: boolean, atEpochSec?: number): Promise<ShoppingProfile | null> {
    const sec = atEpochSec ?? Math.floor(this.#clock.nowMs() / 1000);
    return this.patchProfile(userID, granted ? { aiConsent: true } : { aiConsent: false }).then(async (p) => {
      if (p === null || !granted) return p;
      // patchProfile stamps consent with the injected clock; when a caller
      // supplies an explicit epoch, stamp that instead.
      if (atEpochSec === undefined) return p;
      void sec;
      const rows = await this.#sql.query<Row>(
        `UPDATE user_shopping_profiles SET ai_consent_at_epoch_sec = (($1::jsonb->>'atEpochSec')::bigint), updated_at = NOW()
         WHERE user_id = ($1::jsonb->>'userID') RETURNING *`,
        { userID, atEpochSec: sec },
      );
      const row = rows[0];
      return row === undefined ? p : profileFromRow(row);
    });
  }

  async hasAiConsent(userID: string): Promise<boolean> {
    const profile = await this.getProfile(userID);
    return profile !== null && profile.aiConsentAtEpochSec !== null;
  }

  async deleteAccount(userID: string): Promise<boolean> {
    // Runs cascade to offers, axes, timeline, wallet registrations and
    // bake-off rows; the rest is deleted explicitly, user-scoped.
    await this.#sql.query<Row>(
      `DELETE FROM payment_idempotency_keys WHERE user_id = ($1::jsonb->>'userID') RETURNING idempotency_key`,
      { userID },
    );
    await this.#sql.query<Row>(
      `DELETE FROM checkout_runs WHERE user_id = ($1::jsonb->>'userID') RETURNING run_id`,
      { userID },
    );
    await this.#sql.query<Row>(
      `DELETE FROM device_live_activity_tokens WHERE user_id = ($1::jsonb->>'userID') RETURNING user_id`,
      { userID },
    );
    const rows = await this.#sql.query<Row>(
      `DELETE FROM user_shopping_profiles WHERE user_id = ($1::jsonb->>'userID') RETURNING user_id`,
      { userID },
    );
    return rows.length > 0;
  }

  /** Pay-route helpers: Crossmint ids only, stored back on the profile. */
  async setBuyerProfileID(userID: string, kind: "locker" | "street", buyerProfileID: string): Promise<ShoppingProfile | null> {
    return kind === "locker"
      ? this.patchProfile(userID, { buyerProfileId: buyerProfileID })
      : this.patchProfile(userID, { fallbackStreetBuyerProfileId: buyerProfileID });
  }

  async setBrowserProfileID(userID: string, browserProfileID: string): Promise<ShoppingProfile | null> {
    return this.patchProfile(userID, { browserProfileId: browserProfileID });
  }

  async setOrderIntentID(userID: string, kind: "domestic" | "zero_fx", orderIntentID: string): Promise<ShoppingProfile | null> {
    return kind === "domestic"
      ? this.patchProfile(userID, { activeOrderIntentId: orderIntentID })
      : this.patchProfile(userID, { zeroFxOrderIntentId: orderIntentID });
  }

  // ---- runs ----

  async createRun(input: CreateRunInput): Promise<CheckoutRunRecord> {
    const nowMs = this.#clock.nowMs();
    const nowSec = Math.floor(nowMs / 1000);
    const params: JsonObject = {
      runID: input.runID,
      userID: input.userID,
      walletAuthToken: input.walletAuthToken,
      triggerSource: input.triggerSource ?? "action_button",
      thumbnailFilename: input.thumbnailFilename ?? "",
      phase: input.phase ?? "scanning",
      brandName: input.brandName ?? "Retailer",
      gtin14: input.gtin14 ?? null,
      baseMpn: input.baseMpn ?? null,
      taxCategory: input.taxCategory ?? "standard",
      title: input.title ?? "",
      subtitle: input.subtitle ?? "",
      priceDisplay: input.priceDisplay ?? null,
      sizeDisplay: input.sizeDisplay ?? null,
      paymentSummary: input.paymentSummary ?? null,
      shippingSummary: input.shippingSummary ?? null,
      chainGeneration: input.chainGeneration ?? 1,
      livePinningEnabled: input.livePinningEnabled ?? true,
      activityPushToken: input.activityPushToken ?? null,
      undoDeadlineEpochSec: input.undoDeadlineEpochSec ?? null,
      lockedSku: toJson(input.lockedSku ?? null),
      landedBreakdown: toJson(input.landedBreakdown ?? null),
      candidates: toJson(input.candidates ?? []),
      screenshotAspectRatio: input.screenshotAspectRatio ?? null,
      checkoutChannel: input.checkoutChannel ?? "crossmint",
      crossmintRunID: input.crossmintRunID ?? null,
      crossmintStreamURL: input.crossmintStreamURL ?? null,
      escalationKind: input.escalationKind ?? null,
      sealedSessionURL: input.sealedSessionURL ?? null,
      orderConfirmationNumber: input.orderConfirmationNumber ?? null,
      carrierName: input.carrierName ?? null,
      trackingNumber: input.trackingNumber ?? null,
      estimatedDelivery: input.estimatedDelivery ?? null,
      cancellationPolicyNote: input.cancellationPolicyNote ?? "Free instant void prior to merchant payment capture; post-capture cancellation depends on store dispatch cutoff.",
      dryRun: input.dryRun ?? true,
      productImageURL: input.productImageURL ?? null,
      crossmintTotalMinor: input.crossmintTotalMinor ?? null,
      currencyCode: input.currencyCode ?? null,
      landedTotalMinor: input.landedTotalMinor ?? null,
      selectedOfferID: input.selectedOfferID ?? null,
      awaitingConfirmDeadlineEpochSec: input.awaitingConfirmDeadlineEpochSec ?? null,
      capture: toJson(input.capture ?? null),
      walletUpdatedAtEpochSec: input.walletUpdatedAtEpochSec ?? nowSec,
      chainWindowEndsAtEpochSec: input.chainWindowEndsAtEpochSec ?? null,
      activityStartedAtMs: input.activityStartedAtMs ?? nowMs,
      createdAtMs: input.createdAtMs ?? nowMs,
      updatedAtMs: input.updatedAtMs ?? nowMs,
    };
    const rows = await this.#sql.query<Row>(
      `INSERT INTO checkout_runs (
         run_id, user_id, trigger_source, thumbnail_filename, phase, brand_name, gtin14, base_mpn,
         tax_category, title, subtitle, price_display, size_display, payment_summary, shipping_summary,
         chain_generation, live_pinning_enabled, activity_started_at_ms, chain_window_ends_at_epoch_sec,
         activity_push_token, undo_deadline_epoch_sec, locked_sku_json, landed_breakdown_json,
         candidates_json, screenshot_aspect_ratio, checkout_channel, crossmint_run_id, crossmint_stream_url,
         escalation_kind, sealed_session_url_vault, order_confirmation_number, carrier_name, tracking_number,
         estimated_delivery, cancellation_policy_note, wallet_auth_token, dry_run, product_image_url,
         crossmint_total_minor, currency_code, landed_total_minor, selected_offer_id,
         awaiting_confirm_deadline_epoch_sec, capture_json, wallet_updated_at_epoch_sec,
         created_at_ms, updated_at_ms)
       VALUES (
         ($1::jsonb->>'runID'), ($1::jsonb->>'userID'), ($1::jsonb->>'triggerSource'), ($1::jsonb->>'thumbnailFilename'),
         ($1::jsonb->>'phase'), ($1::jsonb->>'brandName'), ($1::jsonb->>'gtin14'), ($1::jsonb->>'baseMpn'),
         ($1::jsonb->>'taxCategory'), ($1::jsonb->>'title'), ($1::jsonb->>'subtitle'), ($1::jsonb->>'priceDisplay'),
         ($1::jsonb->>'sizeDisplay'), ($1::jsonb->>'paymentSummary'), ($1::jsonb->>'shippingSummary'),
         (($1::jsonb->>'chainGeneration')::integer), (($1::jsonb->>'livePinningEnabled')::boolean),
         (($1::jsonb->>'activityStartedAtMs')::bigint), (($1::jsonb->>'chainWindowEndsAtEpochSec')::bigint),
         ($1::jsonb->>'activityPushToken'), (($1::jsonb->>'undoDeadlineEpochSec')::bigint),
         ($1::jsonb->'lockedSku'), ($1::jsonb->'landedBreakdown'), ($1::jsonb->'candidates'),
         (($1::jsonb->>'screenshotAspectRatio')::double precision), ($1::jsonb->>'checkoutChannel'),
         ($1::jsonb->>'crossmintRunID'), ($1::jsonb->>'crossmintStreamURL'), ($1::jsonb->>'escalationKind'),
         ($1::jsonb->>'sealedSessionURL'), ($1::jsonb->>'orderConfirmationNumber'), ($1::jsonb->>'carrierName'),
         ($1::jsonb->>'trackingNumber'), ($1::jsonb->>'estimatedDelivery'), ($1::jsonb->>'cancellationPolicyNote'),
         ($1::jsonb->>'walletAuthToken'), (($1::jsonb->>'dryRun')::boolean), ($1::jsonb->>'productImageURL'),
         (($1::jsonb->>'crossmintTotalMinor')::integer), ($1::jsonb->>'currencyCode'),
         (($1::jsonb->>'landedTotalMinor')::integer), ($1::jsonb->>'selectedOfferID'),
         (($1::jsonb->>'awaitingConfirmDeadlineEpochSec')::bigint), ($1::jsonb->'capture'),
         (($1::jsonb->>'walletUpdatedAtEpochSec')::bigint),
         (($1::jsonb->>'createdAtMs')::bigint), (($1::jsonb->>'updatedAtMs')::bigint))
       RETURNING *`,
      params,
    );
    const row = rows[0];
    if (row === undefined) throw new Error("run_insert_returned_no_row");
    return runFromRow(row);
  }

  async getRun(userID: string, runID: string): Promise<CheckoutRunRecord | null> {
    const rows = await this.#sql.query<Row>(
      `${RUN_SELECT} WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID')`,
      { userID, runID },
    );
    const row = rows[0];
    return row === undefined ? null : runFromRow(row);
  }

  async getRunByID(runID: string): Promise<CheckoutRunRecord | null> {
    const rows = await this.#sql.query<Row>(`${RUN_SELECT} WHERE run_id = ($1::jsonb->>'runID')`, { runID });
    const row = rows[0];
    return row === undefined ? null : runFromRow(row);
  }

  async listRunsForReplay(limit = 20): Promise<CheckoutRunRecord[]> {
    const rows = await this.#sql.query<Row>(
      `${RUN_SELECT} ORDER BY created_at_ms DESC LIMIT (($1::jsonb->>'limit')::integer)`,
      { limit },
    );
    return rows.map(runFromRow);
  }

  async listRuns(userID: string, limit = 100): Promise<CheckoutRunRecord[]> {
    const rows = await this.#sql.query<Row>(
      `${RUN_SELECT} WHERE user_id = ($1::jsonb->>'userID') ORDER BY created_at_ms DESC LIMIT (($1::jsonb->>'limit')::integer)`,
      { userID, limit },
    );
    return rows.map(runFromRow);
  }

  async listOrderSummaries(userID: string, limit = 100): Promise<OrderSummary[]> {
    const runs = await this.listRuns(userID, limit);
    return runs.map((r) => ({
      runID: r.runID,
      phase: r.phase,
      title: r.title,
      vendorName: r.brandName,
      priceDisplay: r.priceDisplay ?? "",
      statusLine: r.subtitle,
      thumbnailFilename: r.thumbnailFilename,
      productImageURL: r.productImageURL,
      escalationKind: r.escalationKind,
      createdAtEpochSec: Math.floor(r.createdAtMs / 1000),
      livePinningEnabled: r.livePinningEnabled,
      chainGeneration: r.chainGeneration,
      chainWindowEndsAtEpochSec: r.chainWindowEndsAtEpochSec,
      undoDeadlineEpochSec: r.undoDeadlineEpochSec,
      dryRun: r.dryRun,
    }));
  }

  // ---- phase transitions (compare-and-set) ----

  async transitionPhase(args: PhaseTransition): Promise<CheckoutRunRecord | null> {
    const patch = args.patch ?? {};
    const sets: string[] = [`phase = ($1::jsonb->>'toPhase')`, `updated_at_ms = (($1::jsonb->>'nowMs')::bigint)`];
    const params: JsonObject = {
      userID: args.userID,
      runID: args.runID,
      toPhase: args.toPhase,
      fromPhases: toJson([...args.fromPhases]),
      nowMs: this.#clock.nowMs(),
    };
    for (const field of TRANSITION_FIELDS) {
      const v = patchValue(patch, field.key);
      // Only emit a SET when the caller supplied the property (null clears it).
      if (!(field.key in patch)) continue;
      params[field.key] = v;
      sets.push(`${field.column} = (($1::jsonb->>'${field.key}')::${field.cast})`);
    }
    if (patch.lockedSku !== undefined) {
      params["lockedSku"] = toJson(patch.lockedSku);
      sets.push(`locked_sku_json = ($1::jsonb->'lockedSku')`);
    }
    if (patch.landedBreakdown !== undefined) {
      params["landedBreakdown"] = toJson(patch.landedBreakdown);
      sets.push(`landed_breakdown_json = ($1::jsonb->'landedBreakdown')`);
    }
    let generationGuard = "";
    if (args.expectedChainGeneration !== undefined) {
      params["expectedGeneration"] = args.expectedChainGeneration;
      generationGuard = ` AND chain_generation = (($1::jsonb->>'expectedGeneration')::integer)`;
    }
    const rows = await this.#sql.query<Row>(
      `UPDATE checkout_runs SET ${sets.join(", ")}
       WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID')
         AND phase IN (SELECT jsonb_array_elements_text(($1::jsonb->'fromPhases')))${generationGuard}
       RETURNING *`,
      params,
    );
    const row = rows[0];
    return row === undefined ? null : runFromRow(row);
  }

  async transitionToUndoWindow(userID: string, runID: string, undoDeadlineEpochSec: number, patch?: PhaseTransitionPatch): Promise<CheckoutRunRecord | null> {
    return this.transitionPhase({
      userID, runID,
      fromPhases: ["scanning", "ordering"],
      toPhase: "undoWindow",
      patch: { ...patch, undoDeadlineEpochSec, escalationKind: patch?.escalationKind ?? null },
    });
  }

  async transitionToAwaitingConfirm(userID: string, runID: string, patch?: PhaseTransitionPatch, holdSeconds = AWAITING_CONFIRM_HOLD_SECONDS): Promise<CheckoutRunRecord | null> {
    const deadline = Math.floor(this.#clock.nowMs() / 1000) + holdSeconds;
    return this.transitionPhase({
      userID, runID,
      fromPhases: ["scanning"],
      toPhase: "awaitingConfirm",
      patch: { ...patch, awaitingConfirmDeadlineEpochSec: deadline, escalationKind: patch?.escalationKind ?? null },
    });
  }

  async transitionToNeedsAction(userID: string, runID: string, kind: EscalationKind, patch?: PhaseTransitionPatch): Promise<CheckoutRunRecord | null> {
    return this.transitionPhase({
      userID, runID,
      fromPhases: ["scanning", "awaitingConfirm", "undoWindow", "ordering"],
      toPhase: "needsAction",
      patch: { ...patch, escalationKind: kind },
    });
  }

  /** Clearing a needsAction escalation back into ordering/scanning. */
  async clearNeedsAction(userID: string, runID: string, toPhase: Phase, patch?: PhaseTransitionPatch): Promise<CheckoutRunRecord | null> {
    return this.transitionPhase({
      userID, runID,
      fromPhases: ["needsAction"],
      toPhase,
      patch: { ...patch, escalationKind: null },
    });
  }

  async transitionToOrdering(userID: string, runID: string, patch?: PhaseTransitionPatch): Promise<CheckoutRunRecord | null> {
    return this.transitionPhase({
      userID, runID,
      fromPhases: ["undoWindow", "awaitingConfirm", "needsAction", "scanning"],
      toPhase: "ordering",
      patch: { ...patch, escalationKind: null, undoDeadlineEpochSec: null, awaitingConfirmDeadlineEpochSec: null },
    });
  }

  async transitionToPurchased(userID: string, runID: string, patch?: PhaseTransitionPatch): Promise<CheckoutRunRecord | null> {
    const nowSec = Math.floor(this.#clock.nowMs() / 1000);
    return this.transitionPhase({
      userID, runID,
      fromPhases: ["ordering", "needsAction"],
      toPhase: "purchased",
      patch: {
        ...patch,
        escalationKind: null,
        walletUpdatedAtEpochSec: patch?.walletUpdatedAtEpochSec ?? nowSec,
        chainWindowEndsAtEpochSec: patch?.chainWindowEndsAtEpochSec ?? nowSec + 28_200,
      },
    });
  }

  async transitionToShipped(userID: string, runID: string, patch?: PhaseTransitionPatch): Promise<CheckoutRunRecord | null> {
    const nowSec = Math.floor(this.#clock.nowMs() / 1000);
    return this.transitionPhase({
      userID, runID,
      fromPhases: ["purchased"],
      toPhase: "shipped",
      patch: { ...patch, walletUpdatedAtEpochSec: patch?.walletUpdatedAtEpochSec ?? nowSec },
    });
  }

  async transitionToDelivered(userID: string, runID: string, patch?: PhaseTransitionPatch): Promise<CheckoutRunRecord | null> {
    const nowSec = Math.floor(this.#clock.nowMs() / 1000);
    return this.transitionPhase({
      userID, runID,
      fromPhases: ["purchased", "shipped"],
      toPhase: "delivered",
      patch: { ...patch, walletUpdatedAtEpochSec: patch?.walletUpdatedAtEpochSec ?? nowSec },
    });
  }

  async transitionToCancelling(userID: string, runID: string): Promise<CheckoutRunRecord | null> {
    return this.transitionPhase({ userID, runID, fromPhases: PRE_TERMINAL_PHASES, toPhase: "cancelling" });
  }

  async transitionToCancelled(userID: string, runID: string, patch?: PhaseTransitionPatch): Promise<CheckoutRunRecord | null> {
    const nowSec = Math.floor(this.#clock.nowMs() / 1000);
    return this.transitionPhase({
      userID, runID,
      fromPhases: [...PRE_TERMINAL_PHASES, "cancelling"],
      toPhase: "cancelled",
      patch: { ...patch, walletUpdatedAtEpochSec: patch?.walletUpdatedAtEpochSec ?? nowSec },
    });
  }

  async transitionToFailed(userID: string, runID: string, patch?: PhaseTransitionPatch): Promise<CheckoutRunRecord | null> {
    return this.transitionPhase({ userID, runID, fromPhases: PRE_TERMINAL_PHASES, toPhase: "failed", patch });
  }

  async expireAwaitingConfirmHold(userID: string, runID: string, nowEpochSec?: number): Promise<CheckoutRunRecord | null> {
    const nowSec = nowEpochSec ?? Math.floor(this.#clock.nowMs() / 1000);
    const rows = await this.#sql.query<Row>(
      `UPDATE checkout_runs SET phase = 'cancelled', escalation_kind = NULL,
         awaiting_confirm_deadline_epoch_sec = NULL, updated_at_ms = (($1::jsonb->>'nowMs')::bigint),
         wallet_updated_at_epoch_sec = (($1::jsonb->>'nowSec')::bigint)
       WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID')
         AND phase = 'awaitingConfirm'
         AND awaiting_confirm_deadline_epoch_sec IS NOT NULL
         AND awaiting_confirm_deadline_epoch_sec <= (($1::jsonb->>'nowSec')::bigint)
       RETURNING *`,
      { userID, runID, nowSec, nowMs: this.#clock.nowMs() },
    );
    const row = rows[0];
    return row === undefined ? null : runFromRow(row);
  }

  /** Undo window elapsed without a cancel: proceed to ordering (still CAS). */
  async expireUndoWindow(userID: string, runID: string, nowEpochSec?: number): Promise<CheckoutRunRecord | null> {
    const nowSec = nowEpochSec ?? Math.floor(this.#clock.nowMs() / 1000);
    const rows = await this.#sql.query<Row>(
      `UPDATE checkout_runs SET phase = 'ordering', undo_deadline_epoch_sec = NULL,
         updated_at_ms = (($1::jsonb->>'nowMs')::bigint)
       WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID')
         AND phase = 'undoWindow'
         AND undo_deadline_epoch_sec IS NOT NULL
         AND undo_deadline_epoch_sec <= (($1::jsonb->>'nowSec')::bigint)
       RETURNING *`,
      { userID, runID, nowSec, nowMs: this.#clock.nowMs() },
    );
    const row = rows[0];
    return row === undefined ? null : runFromRow(row);
  }

  async listExpiredUndoWindows(nowEpochSec?: number, limit = 100): Promise<CheckoutRunRecord[]> {
    const nowSec = nowEpochSec ?? Math.floor(this.#clock.nowMs() / 1000);
    const rows = await this.#sql.query<Row>(
      `${RUN_SELECT} WHERE phase = 'undoWindow'
         AND undo_deadline_epoch_sec IS NOT NULL
         AND undo_deadline_epoch_sec <= (($1::jsonb->>'nowSec')::bigint)
       ORDER BY undo_deadline_epoch_sec ASC LIMIT (($1::jsonb->>'limit')::integer)`,
      { nowSec, limit },
    );
    return rows.map(runFromRow);
  }

  async listExpiredAwaitingConfirm(nowEpochSec?: number, limit = 100): Promise<CheckoutRunRecord[]> {
    const nowSec = nowEpochSec ?? Math.floor(this.#clock.nowMs() / 1000);
    const rows = await this.#sql.query<Row>(
      `${RUN_SELECT} WHERE phase = 'awaitingConfirm'
         AND awaiting_confirm_deadline_epoch_sec IS NOT NULL
         AND awaiting_confirm_deadline_epoch_sec <= (($1::jsonb->>'nowSec')::bigint)
       ORDER BY awaiting_confirm_deadline_epoch_sec ASC LIMIT (($1::jsonb->>'limit')::integer)`,
      { nowSec, limit },
    );
    return rows.map(runFromRow);
  }

  // ---- candidates & offers ----

  async setCandidates(userID: string, runID: string, candidates: JsonValue): Promise<CheckoutRunRecord | null> {
    const rows = await this.#sql.query<Row>(
      `UPDATE checkout_runs SET candidates_json = ($1::jsonb->'candidates'), updated_at_ms = (($1::jsonb->>'nowMs')::bigint)
       WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID') RETURNING *`,
      { userID, runID, candidates: toJson(candidates), nowMs: this.#clock.nowMs() },
    );
    const row = rows[0];
    return row === undefined ? null : runFromRow(row);
  }

  async replaceOffers(userID: string, runID: string, offers: readonly StoredOfferInput[]): Promise<StoredOfferRecord[]> {
    const owner = await this.getRun(userID, runID);
    if (owner === null) return [];
    await this.#sql.query<Row>(
      `DELETE FROM run_vendor_offers WHERE run_id = ($1::jsonb->>'runID') RETURNING offer_id`,
      { runID },
    );
    const out: StoredOfferRecord[] = [];
    for (const offer of offers) {
      const rows = await this.#sql.query<Row>(
        `INSERT INTO run_vendor_offers (
           offer_id, run_id, partition_bucket, seller_tier, origin_country, vendor_name,
           canonical_checkout_url, affiliate_outbound_url, currency_code, price_source_used,
           item_fob_minor, shipping_minor, customs_duty_minor, tax_gst_vat_minor, gov_fees_minor,
           carrier_fee_minor, landed_total_minor, unit_landed_minor, item_price_display, shipping_display,
           tax_and_duty_display, landed_total_display, delta_badge, tax_regime_applied,
           warnings_json, quarantine_reasons_json, estimated_delivery, in_stock, is_selected,
           provider_id, vendor_domain, breakdown_lines_json, raw_offer_json)
         VALUES (
           ($1::jsonb->>'offerID'), ($1::jsonb->>'runID'), ($1::jsonb->>'partitionBucket'), ($1::jsonb->>'sellerTier'),
           ($1::jsonb->>'originCountry'), ($1::jsonb->>'vendorName'), ($1::jsonb->>'canonicalCheckoutUrl'),
           ($1::jsonb->>'affiliateOutboundUrl'), ($1::jsonb->>'currencyCode'), ($1::jsonb->>'priceSourceUsed'),
           (($1::jsonb->>'itemFobMinor')::integer), (($1::jsonb->>'shippingMinor')::integer),
           (($1::jsonb->>'customsDutyMinor')::integer), (($1::jsonb->>'taxGstVatMinor')::integer),
           (($1::jsonb->>'govFeesMinor')::integer), (($1::jsonb->>'carrierFeeMinor')::integer),
           (($1::jsonb->>'landedTotalMinor')::integer), (($1::jsonb->>'unitLandedMinor')::integer),
           ($1::jsonb->>'itemPriceDisplay'), ($1::jsonb->>'shippingDisplay'), ($1::jsonb->>'taxAndDutyDisplay'),
           ($1::jsonb->>'landedTotalDisplay'), ($1::jsonb->>'deltaBadge'), ($1::jsonb->>'taxRegimeApplied'),
           ($1::jsonb->'warnings'), ($1::jsonb->'quarantineReasons'), ($1::jsonb->>'estimatedDelivery'),
           (($1::jsonb->>'inStock')::boolean), (($1::jsonb->>'isSelected')::boolean),
           ($1::jsonb->>'providerId'), ($1::jsonb->>'vendorDomain'), ($1::jsonb->'breakdownLines'), ($1::jsonb->'rawOffer'))
         RETURNING *`,
        {
          runID,
          offerID: offer.offerID,
          partitionBucket: offer.partitionBucket,
          sellerTier: offer.sellerTier,
          originCountry: offer.originCountry ?? "AU",
          vendorName: offer.vendorName,
          canonicalCheckoutUrl: offer.canonicalCheckoutUrl,
          affiliateOutboundUrl: offer.affiliateOutboundUrl ?? null,
          currencyCode: offer.currencyCode ?? "AUD",
          priceSourceUsed: offer.priceSourceUsed ?? "standard",
          itemFobMinor: offer.itemFobMinor,
          shippingMinor: offer.shippingMinor ?? 0,
          customsDutyMinor: offer.customsDutyMinor ?? 0,
          taxGstVatMinor: offer.taxGstVatMinor ?? 0,
          govFeesMinor: offer.govFeesMinor ?? 0,
          carrierFeeMinor: offer.carrierFeeMinor ?? 0,
          landedTotalMinor: offer.landedTotalMinor,
          unitLandedMinor: offer.unitLandedMinor,
          itemPriceDisplay: offer.itemPriceDisplay,
          shippingDisplay: offer.shippingDisplay,
          taxAndDutyDisplay: offer.taxAndDutyDisplay,
          landedTotalDisplay: offer.landedTotalDisplay,
          deltaBadge: offer.deltaBadge,
          taxRegimeApplied: offer.taxRegimeApplied,
          warnings: toJson([...(offer.warnings ?? [])]),
          quarantineReasons: toJson([...(offer.quarantineReasons ?? [])]),
          estimatedDelivery: offer.estimatedDelivery,
          inStock: offer.inStock ?? true,
          isSelected: offer.isSelected ?? false,
          providerId: offer.providerId ?? "",
          vendorDomain: offer.vendorDomain ?? "",
          breakdownLines: toJson(offer.breakdownLines ?? []),
          rawOffer: toJson(offer.rawOffer ?? null),
        },
      );
      const row = rows[0];
      if (row !== undefined) out.push(offerFromRow(row));
    }
    return out;
  }

  async listOffers(runID: string): Promise<StoredOfferRecord[]> {
    const rows = await this.#sql.query<Row>(
      `SELECT * FROM run_vendor_offers WHERE run_id = ($1::jsonb->>'runID')
       ORDER BY partition_bucket, landed_total_minor ASC, offer_id ASC`,
      { runID },
    );
    return rows.map(offerFromRow);
  }

  async selectOffer(userID: string, runID: string, offerID: string | null): Promise<CheckoutRunRecord | null> {
    // Lock check and selection land in one CAS statement.
    const rows = await this.#sql.query<Row>(
      `UPDATE checkout_runs SET selected_offer_id = ($1::jsonb->>'offerID'), updated_at_ms = (($1::jsonb->>'nowMs')::bigint)
       WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID')
         AND phase NOT IN (${LOCKED_CONFIGURATION_PHASES.map((p) => `'${p}'`).join(", ")})
       RETURNING *`,
      { userID, runID, offerID, nowMs: this.#clock.nowMs() },
    );
    const row = rows[0];
    if (row === undefined) return null;
    await this.#sql.query<Row>(
      `UPDATE run_vendor_offers SET is_selected = (offer_id = ($1::jsonb->>'offerID'))
       WHERE run_id = ($1::jsonb->>'runID') RETURNING offer_id`,
      { runID, offerID },
    );
    return runFromRow(row);
  }

  async setVariationAxes(userID: string, runID: string, axes: readonly VariationAxisInput[]): Promise<boolean> {
    const owner = await this.getRun(userID, runID);
    if (owner === null) return false;
    await this.#sql.query<Row>(
      `DELETE FROM run_variation_axes WHERE run_id = ($1::jsonb->>'runID') RETURNING axis_id`,
      { runID },
    );
    for (const axis of axes) {
      await this.#sql.query<Row>(
        `INSERT INTO run_variation_axes (run_id, axis_id, axis_label, options_json, selected_option, sort_order)
         VALUES (($1::jsonb->>'runID'), ($1::jsonb->>'axisId'), ($1::jsonb->>'label'),
                 ($1::jsonb->'options'), ($1::jsonb->>'selectedOption'), (($1::jsonb->>'sortOrder')::smallint))
         RETURNING run_id`,
        {
          runID,
          axisId: axis.axisId,
          label: axis.label,
          options: toJson([...axis.options]),
          selectedOption: axis.selectedOption ?? null,
          sortOrder: axis.sortOrder ?? 0,
        },
      );
    }
    return true;
  }

  async listVariationAxes(runID: string) {
    const rows = await this.#sql.query<Row>(
      `SELECT * FROM run_variation_axes WHERE run_id = ($1::jsonb->>'runID') ORDER BY sort_order ASC, axis_id ASC`,
      { runID },
    );
    return rows.map((row) => ({
      id: str(row["axis_id"]),
      label: str(row["axis_label"]),
      options: asStringArray(row["options_json"]),
      selectedOption: strOrNull(row["selected_option"]),
    }));
  }

  async setVariationSelection(userID: string, runID: string, axisID: string, option: string | null): Promise<boolean> {
    const rows = await this.#sql.query<Row>(
      `UPDATE run_variation_axes v SET selected_option = ($1::jsonb->>'option')
       FROM checkout_runs r
       WHERE v.run_id = ($1::jsonb->>'runID') AND r.run_id = v.run_id
         AND r.user_id = ($1::jsonb->>'userID') AND v.axis_id = ($1::jsonb->>'axisID')
         AND r.phase NOT IN (${LOCKED_CONFIGURATION_PHASES.map((p) => `'${p}'`).join(", ")})
       RETURNING v.run_id`,
      { userID, runID, axisID, option },
    );
    return rows.length > 0;
  }

  /** Configuration patch: locked (409 at the route) once ordering or later. */
  async patchConfiguration(userID: string, runID: string, patch: ConfigurationPatch): Promise<CheckoutRunRecord | null> {
    let current: CheckoutRunRecord | null = null;
    if (patch.selectedOfferId !== undefined) {
      current = await this.selectOffer(userID, runID, patch.selectedOfferId);
      if (current === null) return null;
    }
    if (patch.variations !== undefined) {
      for (const [axisID, option] of Object.entries(patch.variations)) {
        const ok = await this.setVariationSelection(userID, runID, axisID, option);
        if (!ok) return null;
      }
      current = await this.getRun(userID, runID);
    }
    if (current === null) current = await this.getRun(userID, runID);
    return current;
  }

  async isConfigurationLocked(userID: string, runID: string): Promise<boolean> {
    const run = await this.getRun(userID, runID);
    return run !== null && LOCKED_CONFIGURATION_PHASES.includes(run.phase);
  }

  // ---- timeline ----

  async appendTimelineEvent(runID: string, event: TimelineEventInput): Promise<OrderTimelineEvent | null> {
    const rows = await this.#sql.query<Row>(
      `INSERT INTO run_timeline_events (run_id, step_key, title, detail, state)
       VALUES (($1::jsonb->>'runID'), ($1::jsonb->>'stepKey'), ($1::jsonb->>'title'),
               ($1::jsonb->>'detail'), ($1::jsonb->>'state'))
       RETURNING *`,
      { runID, stepKey: event.stepKey, title: event.title, detail: event.detail, state: event.state },
    );
    const row = rows[0];
    return row === undefined ? null : timelineFromRow(row);
  }

  async listTimelineEvents(runID: string): Promise<OrderTimelineEvent[]> {
    const rows = await this.#sql.query<Row>(
      `SELECT * FROM run_timeline_events WHERE run_id = ($1::jsonb->>'runID') ORDER BY event_id ASC`,
      { runID },
    );
    return rows.map(timelineFromRow);
  }

  // ---- live-activity tokens & rotation ----

  async registerLiveActivityTokens(args: {
    userID: string;
    pushToStartToken?: string;
    runID?: string;
    activityPushToken?: string;
  }): Promise<void> {
    if (args.pushToStartToken !== undefined) {
      await this.#sql.query<Row>(
        `INSERT INTO device_live_activity_tokens (user_id, push_to_start_token, updated_at)
         VALUES (($1::jsonb->>'userID'), ($1::jsonb->>'pushToStartToken'), NOW())
         ON CONFLICT (user_id) DO UPDATE SET push_to_start_token = EXCLUDED.push_to_start_token, updated_at = NOW()
         RETURNING user_id`,
        { userID: args.userID, pushToStartToken: args.pushToStartToken },
      );
    }
    if (args.runID !== undefined && args.activityPushToken !== undefined) {
      await this.#sql.query<Row>(
        `UPDATE checkout_runs SET activity_push_token = ($1::jsonb->>'activityPushToken'),
           updated_at_ms = (($1::jsonb->>'nowMs')::bigint)
         WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID') RETURNING run_id`,
        { userID: args.userID, runID: args.runID, activityPushToken: args.activityPushToken, nowMs: this.#clock.nowMs() },
      );
    }
  }

  async getPushToStartToken(userID: string): Promise<string | null> {
    const rows = await this.#sql.query<Row>(
      `SELECT push_to_start_token FROM device_live_activity_tokens WHERE user_id = ($1::jsonb->>'userID')`,
      { userID },
    );
    const row = rows[0];
    return row === undefined ? null : strOrNull(row["push_to_start_token"]);
  }

  async clearActivityPushToken(userID: string, runID: string): Promise<void> {
    await this.#sql.query<Row>(
      `UPDATE checkout_runs SET activity_push_token = NULL, updated_at_ms = (($1::jsonb->>'nowMs')::bigint)
       WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID') RETURNING run_id`,
      { userID, runID, nowMs: this.#clock.nowMs() },
    );
  }

  async clearPushToStartToken(userID: string, token: string): Promise<boolean> {
    const rows = await this.#sql.query<Row>(
      `DELETE FROM device_live_activity_tokens
       WHERE user_id = ($1::jsonb->>'userID') AND push_to_start_token = ($1::jsonb->>'token') RETURNING user_id`,
      { userID, token },
    );
    return rows.length > 0;
  }

  async getRotationState(runID: string, userID?: string): Promise<RotationState | null> {
    if (userID !== undefined) {
      const run = await this.getRun(userID, runID);
      return run === null ? null : rotationFromRow({
        run_id: run.runID, chain_generation: run.chainGeneration,
        activity_started_at_ms: run.activityStartedAtMs,
        chain_window_ends_at_epoch_sec: run.chainWindowEndsAtEpochSec,
        live_pinning_enabled: run.livePinningEnabled,
        activity_push_token: run.activityPushToken, phase: run.phase,
      });
    }
    const rows = await this.#sql.query<Row>(`${RUN_SELECT} WHERE run_id = ($1::jsonb->>'runID')`, { runID });
    const row = rows[0];
    return row === undefined ? null : rotationFromRow(row);
  }

  async advanceRotation(args: {
    userID: string;
    runID: string;
    expectedGeneration: number;
    nextCycleStartedAtEpochSec: number;
    nextChainWindowEndsAtEpochSec: number;
  }): Promise<RotationState | null> {
    // CAS on generation: a stale scheduler loses and must not roll the cycle.
    const rows = await this.#sql.query<Row>(
      `UPDATE checkout_runs SET
         chain_generation = chain_generation + 1,
         activity_started_at_ms = (($1::jsonb->>'nextCycleStartedAtEpochSec')::bigint) * 1000,
         chain_window_ends_at_epoch_sec = (($1::jsonb->>'nextChainWindowEndsAtEpochSec')::bigint),
         activity_push_token = NULL,
         updated_at_ms = (($1::jsonb->>'nowMs')::bigint)
       WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID')
         AND chain_generation = (($1::jsonb->>'expectedGeneration')::integer)
         AND phase IN ('purchased', 'shipped')
       RETURNING *`,
      {
        userID: args.userID, runID: args.runID,
        expectedGeneration: args.expectedGeneration,
        nextCycleStartedAtEpochSec: args.nextCycleStartedAtEpochSec,
        nextChainWindowEndsAtEpochSec: args.nextChainWindowEndsAtEpochSec,
        nowMs: this.#clock.nowMs(),
      },
    );
    const row = rows[0];
    return row === undefined ? null : rotationFromRow(row);
  }

  async setLivePinningEnabled(userID: string, runID: string, enabled: boolean): Promise<CheckoutRunRecord | null> {
    const rows = await this.#sql.query<Row>(
      `UPDATE checkout_runs SET live_pinning_enabled = (($1::jsonb->>'enabled')::boolean),
         updated_at_ms = (($1::jsonb->>'nowMs')::bigint)
       WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID') RETURNING *`,
      { userID, runID, enabled, nowMs: this.#clock.nowMs() },
    );
    const row = rows[0];
    return row === undefined ? null : runFromRow(row);
  }

  async listRunsDueForRotation(nowEpochSec: number, limit = 100): Promise<RotationState[]> {
    const rows = await this.#sql.query<Row>(
      `${RUN_SELECT} WHERE live_pinning_enabled = TRUE
         AND phase IN ('purchased', 'shipped')
         AND chain_window_ends_at_epoch_sec IS NOT NULL
         AND chain_window_ends_at_epoch_sec <= (($1::jsonb->>'nowSec')::bigint)
       ORDER BY chain_window_ends_at_epoch_sec ASC LIMIT (($1::jsonb->>'limit')::integer)`,
      { nowSec: nowEpochSec, limit },
    );
    return rows.map(rotationFromRow);
  }

  // ---- wallet orders & devices ----

  async getWalletOrder(runID: string): Promise<WalletOrderRecord | null> {
    const rows = await this.#sql.query<Row>(`${RUN_SELECT} WHERE run_id = ($1::jsonb->>'runID')`, { runID });
    const row = rows[0];
    return row === undefined ? null : walletFromRow(row);
  }

  async getWalletOrderForUser(userID: string, runID: string): Promise<WalletOrderRecord | null> {
    const rows = await this.#sql.query<Row>(
      `${RUN_SELECT} WHERE run_id = ($1::jsonb->>'runID') AND user_id = ($1::jsonb->>'userID')`,
      { userID, runID },
    );
    const row = rows[0];
    return row === undefined ? null : walletFromRow(row);
  }

  async touchWalletOrder(runID: string, atEpochSec: number): Promise<WalletOrderRecord | null> {
    const rows = await this.#sql.query<Row>(
      `UPDATE checkout_runs SET wallet_updated_at_epoch_sec = (($1::jsonb->>'atEpochSec')::bigint),
         updated_at_ms = (($1::jsonb->>'nowMs')::bigint)
       WHERE run_id = ($1::jsonb->>'runID') RETURNING *`,
      { runID, atEpochSec, nowMs: this.#clock.nowMs() },
    );
    const row = rows[0];
    return row === undefined ? null : walletFromRow(row);
  }

  async registerWalletDevice(args: {
    deviceLibraryIdentifier: string;
    orderTypeIdentifier: string;
    orderIdentifier: string;
    pushToken: string;
  }): Promise<{ created: boolean; registration: WalletDeviceRegistration }> {
    const existing = await this.#sql.query<Row>(
      `SELECT * FROM wallet_device_registrations
       WHERE device_library_identifier = ($1::jsonb->>'deviceLibraryIdentifier')
         AND order_type_identifier = ($1::jsonb->>'orderTypeIdentifier')
         AND order_identifier = ($1::jsonb->>'orderIdentifier')`,
      args,
    );
    const created = existing[0] === undefined;
    const rows = await this.#sql.query<Row>(
      `INSERT INTO wallet_device_registrations (device_library_identifier, order_type_identifier, order_identifier, push_token)
       VALUES (($1::jsonb->>'deviceLibraryIdentifier'), ($1::jsonb->>'orderTypeIdentifier'),
               ($1::jsonb->>'orderIdentifier'), ($1::jsonb->>'pushToken'))
       ON CONFLICT (device_library_identifier, order_type_identifier, order_identifier)
       DO UPDATE SET push_token = EXCLUDED.push_token, registered_at = NOW()
       RETURNING *`,
      args,
    );
    const row = rows[0];
    if (row === undefined) throw new Error("wallet_registration_returned_no_row");
    return { created, registration: registrationFromRow(row) };
  }

  async unregisterWalletDevice(args: {
    deviceLibraryIdentifier: string;
    orderTypeIdentifier: string;
    orderIdentifier: string;
  }): Promise<boolean> {
    const rows = await this.#sql.query<Row>(
      `DELETE FROM wallet_device_registrations
       WHERE device_library_identifier = ($1::jsonb->>'deviceLibraryIdentifier')
         AND order_type_identifier = ($1::jsonb->>'orderTypeIdentifier')
         AND order_identifier = ($1::jsonb->>'orderIdentifier') RETURNING order_identifier`,
      args,
    );
    return rows.length > 0;
  }

  async getWalletPushTokens(runID: string): Promise<string[]> {
    const rows = await this.#sql.query<Row>(
      `SELECT push_token FROM wallet_device_registrations WHERE order_identifier = ($1::jsonb->>'runID')`,
      { runID },
    );
    return rows.map((r) => str(r["push_token"])).filter((t) => t !== "");
  }

  async listWalletRegistrationsForDevice(
    deviceLibraryIdentifier: string,
    orderTypeIdentifier: string,
    modifiedSinceEpochSec?: number | null,
  ): Promise<WalletDeviceRegistration[]> {
    const rows = await this.#sql.query<Row>(
      `SELECT r.* FROM wallet_device_registrations r
       JOIN checkout_runs c ON c.run_id = r.order_identifier
       WHERE r.device_library_identifier = ($1::jsonb->>'deviceLibraryIdentifier')
         AND r.order_type_identifier = ($1::jsonb->>'orderTypeIdentifier')
         AND (($1::jsonb->>'modifiedSinceEpochSec') IS NULL
              OR COALESCE(c.wallet_updated_at_epoch_sec, 0) >= (($1::jsonb->>'modifiedSinceEpochSec')::bigint))
       ORDER BY r.order_identifier ASC`,
      { deviceLibraryIdentifier, orderTypeIdentifier, modifiedSinceEpochSec: modifiedSinceEpochSec ?? null },
    );
    return rows.map(registrationFromRow);
  }

  // ---- payment idempotency ----

  async claimPayment(args: PaymentClaim): Promise<PaymentClaimResult> {
    const key = `${args.crossmintRunID}:${args.interactionRequestID}`;
    const params: JsonObject = {
      idempotencyKey: key,
      userID: args.userID ?? null,
      runID: args.runID ?? null,
      crossmintRunID: args.crossmintRunID,
      interactionRequestID: args.interactionRequestID,
      paymentMessageID: args.paymentMessageID ?? null,
      orderIntentRef: args.orderIntentRef ?? null,
      nowSec: Math.floor(this.#clock.nowMs() / 1000),
    };
    const rows = await this.#sql.query<Row>(
      `INSERT INTO payment_idempotency_keys
         (idempotency_key, user_id, run_id, crossmint_run_id, interaction_request_id,
          payment_message_id, order_intent_ref, created_at_epoch_sec)
       VALUES (($1::jsonb->>'idempotencyKey'), ($1::jsonb->>'userID'), ($1::jsonb->>'runID'),
               ($1::jsonb->>'crossmintRunID'), ($1::jsonb->>'interactionRequestID'),
               ($1::jsonb->>'paymentMessageID'), ($1::jsonb->>'orderIntentRef'),
               (($1::jsonb->>'nowSec')::bigint))
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
      params,
    );
    if (rows[0] !== undefined) {
      return { claimed: true, idempotencyKey: key, paymentMessageID: strOrNull(rows[0]["payment_message_id"]) };
    }
    const existing = await this.getPaymentClaim(args.crossmintRunID, args.interactionRequestID);
    return {
      claimed: false,
      idempotencyKey: key,
      paymentMessageID: existing?.paymentMessageID ?? null,
    };
  }

  async getPaymentClaim(crossmintRunID: string, interactionRequestID: string): Promise<PaymentClaimResult | null> {
    const key = `${crossmintRunID}:${interactionRequestID}`;
    const rows = await this.#sql.query<Row>(
      `SELECT * FROM payment_idempotency_keys WHERE idempotency_key = ($1::jsonb->>'idempotencyKey')`,
      { idempotencyKey: key },
    );
    const row = rows[0];
    if (row === undefined) return null;
    return {
      claimed: true,
      idempotencyKey: key,
      paymentMessageID: strOrNull(row["payment_message_id"]),
    };
  }

  async recordPaymentMessage(args: {
    crossmintRunID: string;
    interactionRequestID: string;
    paymentMessageID: string;
  }): Promise<{ recorded: boolean; paymentMessageID: string }> {
    const rows = await this.#sql.query<Row>(
      `INSERT INTO checkout_message_idempotency (crossmint_run_id, interaction_request_id, payment_message_id)
       VALUES (($1::jsonb->>'crossmintRunID'), ($1::jsonb->>'interactionRequestID'), ($1::jsonb->>'paymentMessageID'))
       ON CONFLICT (crossmint_run_id, interaction_request_id) DO NOTHING RETURNING *`,
      args,
    );
    if (rows[0] !== undefined) {
      return { recorded: true, paymentMessageID: args.paymentMessageID };
    }
    const existing = await this.#sql.query<Row>(
      `SELECT payment_message_id FROM checkout_message_idempotency
       WHERE crossmint_run_id = ($1::jsonb->>'crossmintRunID')
         AND interaction_request_id = ($1::jsonb->>'interactionRequestID')`,
      args,
    );
    const row = existing[0];
    return { recorded: false, paymentMessageID: row === undefined ? args.paymentMessageID : str(row["payment_message_id"]) };
  }

  async hasPaymentMessage(crossmintRunID: string, interactionRequestID: string): Promise<boolean> {
    const rows = await this.#sql.query<Row>(
      `SELECT payment_message_id FROM checkout_message_idempotency
       WHERE crossmint_run_id = ($1::jsonb->>'crossmintRunID')
         AND interaction_request_id = ($1::jsonb->>'interactionRequestID')`,
      { crossmintRunID, interactionRequestID },
    );
    return rows.length > 0;
  }

  // ---- bake-off ----

  async recordBakeoffAttempt(input: BakeoffRecordInput): Promise<BakeoffProviderRun> {
    const rows = await this.#sql.query<Row>(
      `INSERT INTO bakeoff_provider_runs (
         id, run_id, user_id, stage, provider_id, live, ok, error_code, latency_ms,
         cost_micro_usd, resolved_identity, best_landed_total_minor, offer_count,
         offers_json, created_at_epoch_sec)
       VALUES (($1::jsonb->>'id'), ($1::jsonb->>'runID'), ($1::jsonb->>'userID'), ($1::jsonb->>'stage'),
               ($1::jsonb->>'providerId'), (($1::jsonb->>'live')::boolean), (($1::jsonb->>'ok')::boolean),
               ($1::jsonb->>'errorCode'), (($1::jsonb->>'latencyMs')::integer),
               (($1::jsonb->>'costMicroUsd')::integer), ($1::jsonb->>'resolvedIdentity'),
               (($1::jsonb->>'bestLandedTotalMinor')::integer), (($1::jsonb->>'offerCount')::integer),
               ($1::jsonb->'offers'), (($1::jsonb->>'createdAtEpochSec')::bigint))
       ON CONFLICT (id) DO UPDATE SET
         live = EXCLUDED.live, ok = EXCLUDED.ok, error_code = EXCLUDED.error_code,
         latency_ms = EXCLUDED.latency_ms, cost_micro_usd = EXCLUDED.cost_micro_usd,
         resolved_identity = EXCLUDED.resolved_identity,
         best_landed_total_minor = EXCLUDED.best_landed_total_minor,
         offer_count = EXCLUDED.offer_count, offers_json = EXCLUDED.offers_json,
         created_at_epoch_sec = EXCLUDED.created_at_epoch_sec
       RETURNING *`,
      {
        id: input.id,
        runID: input.runID,
        userID: null,
        stage: input.stage,
        providerId: input.providerId,
        live: input.live,
        ok: input.ok,
        errorCode: input.errorCode,
        latencyMs: input.latencyMs,
        costMicroUsd: input.costMicroUsd,
        resolvedIdentity: input.resolvedIdentity,
        bestLandedTotalMinor: input.bestLandedTotalMinor,
        offerCount: input.offerCount,
        offers: toJson(input.offers ?? null),
        createdAtEpochSec: input.createdAtEpochSec,
      },
    );
    const row = rows[0];
    if (row === undefined) throw new Error("bakeoff_insert_returned_no_row");
    return {
      id: str(row["id"]),
      runID: str(row["run_id"]),
      stage: str(row["stage"]) as BakeoffStage,
      providerId: str(row["provider_id"]),
      live: bool(row["live"]),
      ok: bool(row["ok"]),
      errorCode: strOrNull(row["error_code"]),
      latencyMs: num(row["latency_ms"]),
      costMicroUsd: num(row["cost_micro_usd"]),
      resolvedIdentity: strOrNull(row["resolved_identity"]),
      bestLandedTotalMinor: nullableNum(row["best_landed_total_minor"]),
      offerCount: num(row["offer_count"]),
      createdAtEpochSec: num(row["created_at_epoch_sec"]),
    };
  }

  async listBakeoffRuns(stage: BakeoffStage, runID?: string): Promise<BakeoffProviderRun[]> {
    const rows = runID === undefined
      ? await this.#sql.query<Row>(
          `SELECT * FROM bakeoff_provider_runs WHERE stage = ($1::jsonb->>'stage') ORDER BY created_at_epoch_sec ASC, id ASC`,
          { stage },
        )
      : await this.#sql.query<Row>(
          `SELECT * FROM bakeoff_provider_runs WHERE stage = ($1::jsonb->>'stage') AND run_id = ($1::jsonb->>'runID') ORDER BY created_at_epoch_sec ASC, id ASC`,
          { stage, runID },
        );
    return rows.map((row) => ({
      id: str(row["id"]),
      runID: str(row["run_id"]),
      stage: str(row["stage"]) as BakeoffStage,
      providerId: str(row["provider_id"]),
      live: bool(row["live"]),
      ok: bool(row["ok"]),
      errorCode: strOrNull(row["error_code"]),
      latencyMs: num(row["latency_ms"]),
      costMicroUsd: num(row["cost_micro_usd"]),
      resolvedIdentity: strOrNull(row["resolved_identity"]),
      bestLandedTotalMinor: nullableNum(row["best_landed_total_minor"]),
      offerCount: num(row["offer_count"]),
      createdAtEpochSec: num(row["created_at_epoch_sec"]),
    }));
  }

  /**
   * Per-stage summary: agreement is against the consensus identity per
   * capture (most frequent resolved_identity among ok runs of that stage);
   * landed-price accuracy compares best_landed_total_minor to the run's
   * checkout/landed total within 5% + 300 minor units.
   */
  async summarizeBakeoff(stage: BakeoffStage): Promise<BakeoffStageSummary> {
    const rows = await this.#sql.query<Row>(
      `WITH per_run AS (
         SELECT b.run_id, b.resolved_identity, COUNT(*) AS n
         FROM bakeoff_provider_runs b
         WHERE b.stage = ($1::jsonb->>'stage') AND b.ok AND b.resolved_identity IS NOT NULL
         GROUP BY b.run_id, b.resolved_identity
       ), consensus AS (
         SELECT DISTINCT ON (run_id) run_id, resolved_identity AS identity
         FROM per_run ORDER BY run_id, n DESC, resolved_identity ASC
       )
       SELECT b.provider_id, b.live,
         COUNT(*)::bigint AS runs,
         SUM(CASE WHEN b.ok THEN 1 ELSE 0 END)::bigint AS ok_runs,
         SUM(CASE WHEN b.ok AND b.resolved_identity IS NOT NULL THEN 1 ELSE 0 END)::bigint AS identified_runs,
         SUM(CASE WHEN b.ok AND c.identity IS NOT NULL AND b.resolved_identity = c.identity THEN 1 ELSE 0 END)::bigint AS agreed_runs,
         SUM(CASE WHEN NOT b.ok THEN 1 ELSE 0 END)::bigint AS failed_runs,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY b.latency_ms) AS median_latency_ms,
         SUM(b.cost_micro_usd)::bigint AS total_cost_micro_usd,
         SUM(CASE WHEN b.best_landed_total_minor IS NOT NULL AND COALESCE(r.crossmint_total_minor, r.landed_total_minor) IS NOT NULL THEN 1 ELSE 0 END)::bigint AS priced_runs,
         SUM(CASE WHEN b.best_landed_total_minor IS NOT NULL AND COALESCE(r.crossmint_total_minor, r.landed_total_minor) IS NOT NULL
                    AND ABS(b.best_landed_total_minor - COALESCE(r.crossmint_total_minor, r.landed_total_minor))
                        <= 300 + (COALESCE(r.crossmint_total_minor, r.landed_total_minor) * 5 / 100)
                  THEN 1 ELSE 0 END)::bigint AS price_ok_runs,
         COUNT(DISTINCT b.run_id)::bigint AS captures
       FROM bakeoff_provider_runs b
       LEFT JOIN consensus c ON c.run_id = b.run_id
       LEFT JOIN checkout_runs r ON r.run_id = b.run_id
       WHERE b.stage = ($1::jsonb->>'stage')
       GROUP BY b.provider_id, b.live
       ORDER BY b.provider_id ASC`,
      { stage },
    );
    const providers: BakeoffProviderStat[] = rows.map((row) => {
      const runs = num(row["runs"]);
      const identified = num(row["identified_runs"]);
      const priced = num(row["priced_runs"]);
      return {
        providerId: str(row["provider_id"]),
        displayName: str(row["provider_id"]),
        stage,
        live: bool(row["live"]),
        missingEnv: [],
        runs,
        matchRatePpm: identified > 0 ? Math.round((num(row["agreed_runs"]) * 1_000_000) / identified) : null,
        medianLatencyMs: nullableNum(row["median_latency_ms"]) === null ? null : Math.round(num(row["median_latency_ms"])),
        costPer1kMicroUsd: runs > 0 ? Math.round((num(row["total_cost_micro_usd"]) * 1000) / runs) : null,
        failureRatePpm: runs > 0 ? Math.round((num(row["failed_runs"]) * 1_000_000) / runs) : null,
        priceAccuracyRatePpm: priced > 0 ? Math.round((num(row["price_ok_runs"]) * 1_000_000) / priced) : null,
        listPricePer1kDisplay: "",
      };
    });

    const lastRows = await this.#sql.query<Row>(
      `SELECT run_id FROM bakeoff_provider_runs WHERE stage = ($1::jsonb->>'stage')
       ORDER BY created_at_epoch_sec DESC, id DESC LIMIT 1`,
      { stage },
    );
    let captureCount = 0;
    for (const p of rows) captureCount = Math.max(captureCount, num(p["captures"]));

    let lastCapture: BakeoffSummaryResponse["lastCapture"] = null;
    const lastRow = lastRows[0];
    if (lastRow !== undefined) {
      const lastRunID = str(lastRow["run_id"]);
      const run = await this.getRunByID(lastRunID);
      const attempts = await this.listBakeoffRuns(stage, lastRunID);
      const settled = attempts.filter((a) => a.ok && a.resolvedIdentity !== null);
      const freq = new Map<string, number>();
      for (const a of settled) {
        const key = a.resolvedIdentity ?? "";
        freq.set(key, (freq.get(key) ?? 0) + 1);
      }
      let consensus: string | null = null;
      let best = -1;
      for (const [identity, count] of freq) {
        if (count > best) { best = count; consensus = identity; }
      }
      const checkoutTotal = run?.crossmintTotalMinor ?? run?.landedTotalMinor ?? null;
      let priceWithin = 0;
      if (checkoutTotal !== null) {
        for (const a of attempts) {
          if (a.bestLandedTotalMinor !== null && Math.abs(a.bestLandedTotalMinor - checkoutTotal) <= 300 + Math.round((checkoutTotal * 5) / 100)) priceWithin += 1;
        }
      }
      lastCapture = {
        runID: lastRunID,
        title: run?.title ?? "",
        thumbnailFilename: run?.thumbnailFilename ?? "",
        productImageURL: run?.productImageURL ?? null,
        agreed: consensus === null ? 0 : settled.filter((a) => a.resolvedIdentity === consensus).length,
        total: attempts.length,
        priceWithinToleranceCount: priceWithin,
      };
    }

    let liveCount = 0;
    let offlineCount = 0;
    for (const p of providers) {
      if (p.live) liveCount += p.runs; else offlineCount += p.runs;
    }
    return { stage, captureCount, providers, lastCapture, liveCount, offlineCount };
  }

  async getBakeoffSummary(stage: BakeoffStage): Promise<BakeoffSummaryResponse> {
    const s = await this.summarizeBakeoff(stage);
    let leader: BakeoffProviderStat | null = null;
    for (const p of s.providers) {
      if (leader === null) { leader = p; continue; }
      const pMatch = p.matchRatePpm ?? -1;
      const lMatch = leader.matchRatePpm ?? -1;
      if (pMatch > lMatch) { leader = p; continue; }
      if (pMatch === lMatch && p.runs > leader.runs) leader = p;
    }
    return {
      stage: s.stage,
      captureCount: s.captureCount,
      leader,
      providers: s.providers,
      lastCapture: s.lastCapture,
      liveCount: s.liveCount,
      offlineCount: s.offlineCount,
    };
  }

  // ---- detail assembly (routes share this shape) ----

  async getOrderDetail(userID: string, runID: string): Promise<OrderDetailResponse | null> {
    const run = await this.getRun(userID, runID);
    if (run === null) return null;
    const profile = await this.getOrCreateProfile(userID);
    const offers = await this.listOffers(runID);
    const timeline = await this.listTimelineEvents(runID);
    const axes = await this.listVariationAxes(runID);
    const selected = offers.find((o) => o.offerID === run.selectedOfferID) ?? offers.find((o) => o.isSelected) ?? null;
    const vendorOffers = offers.map((o) => ({
      id: o.offerID,
      vendorName: o.vendorName,
      vendorDomain: o.vendorDomain ?? "",
      canonicalCheckoutUrl: o.canonicalCheckoutUrl,
      affiliateOutboundUrl: o.affiliateOutboundUrl ?? null,
      originCountry: o.originCountry ?? "",
      bucket: o.partitionBucket as OrderDetailResponse["vendorComparisons"][number]["bucket"],
      sellerTier: o.sellerTier as OrderDetailResponse["vendorComparisons"][number]["sellerTier"],
      priceSourceUsed: o.priceSourceUsed as OrderDetailResponse["vendorComparisons"][number]["priceSourceUsed"],
      itemPriceDisplay: o.itemPriceDisplay,
      shippingDisplay: o.shippingDisplay,
      taxAndDutyDisplay: o.taxAndDutyDisplay,
      landedTotalDisplay: o.landedTotalDisplay,
      landedTotalMinor: o.landedTotalMinor,
      deltaBadge: o.deltaBadge,
      taxRegimeApplied: o.taxRegimeApplied,
      warnings: [...(o.warnings ?? [])],
      quarantineReasons: [...(o.quarantineReasons ?? [])],
      estimatedDelivery: o.estimatedDelivery,
      inStock: o.inStock ?? true,
      isSelected: o.offerID === (run.selectedOfferID ?? selected?.offerID ?? ""),
      providerId: o.providerId ?? "",
      breakdownLines: Array.isArray(o.breakdownLines) ? (o.breakdownLines as unknown as OrderDetailResponse["vendorComparisons"][number]["breakdownLines"]) : [],
    }));
    const banner = run.phase === "needsAction" && run.escalationKind !== null
      ? {
          kind: run.escalationKind,
          title: run.escalationKind === "three_ds" ? "3DS verification required" : run.escalationKind === "price_drift" ? "Price changed at checkout · Approve" : "Confirm to continue",
          body: run.subtitle,
          ctaLabel: run.escalationKind === "three_ds" ? "Enter Code" : "Approve",
          ctaURL: run.escalationKind === "three_ds" ? `pressbuy://runs/${run.runID}/three-ds` : `pressbuy://runs/${run.runID}/detail`,
        }
      : null;
    const canModify = !LOCKED_CONFIGURATION_PHASES.includes(run.phase);
    return {
      runID: run.runID,
      phase: run.phase,
      contentState: {
        phase: run.phase,
        title: run.title,
        subtitle: run.subtitle,
        ...(run.priceDisplay !== null ? { priceDisplay: run.priceDisplay } : {}),
        ...(run.sizeDisplay !== null ? { sizeDisplay: run.sizeDisplay } : {}),
        ...(run.paymentSummary !== null ? { paymentSummary: run.paymentSummary } : {}),
        ...(run.shippingSummary !== null ? { shippingSummary: run.shippingSummary } : {}),
        ...(run.undoDeadlineEpochSec !== null ? { undoDeadline: run.undoDeadlineEpochSec } : {}),
        ...(run.chainWindowEndsAtEpochSec !== null ? { chainWindowEndsAt: run.chainWindowEndsAtEpochSec } : {}),
        ...(run.escalationKind !== null ? { escalationKind: run.escalationKind } : {}),
      },
      productTitle: run.title,
      brandName: run.brandName,
      canonicalGTIN14: run.gtin14,
      normalizedBaseMPN: run.baseMpn,
      thumbnailFilename: run.thumbnailFilename,
      productImageURL: run.productImageURL,
      selectedVendorName: selected?.vendorName ?? run.brandName,
      selectedVendorTierLabel: selected?.sellerTier ?? "",
      priceDisplay: run.priceDisplay ?? selected?.landedTotalDisplay ?? "",
      landedTotalMinor: run.landedTotalMinor ?? selected?.landedTotalMinor ?? 0,
      currencyCode: (run.currencyCode ?? selected?.currencyCode ?? profile.currencyCode) as CurrencyCode,
      landedBreakdown: run.landedBreakdown,
      maskedPaymentMethod: run.paymentSummary ?? profile.maskedPaymentSummary,
      shippingDestinationSummary: run.shippingSummary ?? profile.shippingSummary,
      orderConfirmationNumber: run.orderConfirmationNumber,
      carrierName: run.carrierName,
      trackingNumber: run.trackingNumber,
      estimatedDelivery: run.estimatedDelivery,
      canModifyOrSwitchVendor: canModify,
      canConfirm: run.phase === "awaitingConfirm" || run.phase === "undoWindow",
      canCancelInPressBuy: !TERMINAL_PHASES.includes(run.phase),
      cancellationPolicyNote: run.cancellationPolicyNote,
      actionBanner: banner,
      candidates: Array.isArray(run.candidates) ? (run.candidates as unknown as OrderDetailResponse["candidates"]) : [],
      screenshotAspectRatio: run.screenshotAspectRatio,
      variations: axes,
      vendorComparisons: vendorOffers,
      timeline,
      loopholeWindow: {
        isPinnedActive: run.livePinningEnabled,
        currentGeneration: run.chainGeneration,
        cycleDurationSeconds: 28_200,
        currentCycleStartedAtEpochSec: Math.floor(run.activityStartedAtMs / 1000),
        nextRenewalAtEpochSec: run.chainWindowEndsAtEpochSec ?? Math.floor(run.activityStartedAtMs / 1000) + 28_200,
      },
      walletOrder: {
        isEligible: run.walletAuthToken !== "",
        orderTypeIdentifier: WALLET_ORDER_TYPE_ID,
        orderIdentifier: run.runID,
        lastUpdatedEpochSec: run.walletUpdatedAtEpochSec,
        signingConfigured: false,
      },
      checkoutChannel: run.checkoutChannel as CheckoutChannel,
      dryRun: run.dryRun,
      sealedSessionURL: run.sealedSessionURL,
    };
  }
}

function walletFromRow(row: Row): WalletOrderRecord {
  return {
    runID: str(row["run_id"]),
    userID: str(row["user_id"]),
    orderTypeIdentifier: WALLET_ORDER_TYPE_ID,
    walletAuthToken: str(row["wallet_auth_token"]),
    phase: str(row["phase"]),
    walletUpdatedAtEpochSec: nullableNum(row["wallet_updated_at_epoch_sec"]),
    updatedAtMs: num(row["updated_at_ms"]),
  };
}

/** Convenience alias matching the workstream name in docs/BACKEND_ARCH.md. */
export type RunStore = PostgresRunStore;
