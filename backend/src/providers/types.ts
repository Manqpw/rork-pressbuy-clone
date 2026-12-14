import type { Clock, EnvBag, FetchLike } from "../types/ports";
import type {
  CurrencyCode,
  FxTable,
  Market,
  RawVendorOffer,
  UsZipTaxRule,
} from "../types/contracts";

export type ProviderStage =
  | "vision"
  | "visual_search"
  | "catalog_feed"
  | "fx"
  | "us_tax"
  | "checkout"
  | "deeplink";

export interface ProviderDeps {
  readonly env: EnvBag;
  readonly fetch: FetchLike;
  readonly clock: Clock;
}

export interface ProviderAdapterBase {
  readonly id: string;
  readonly stage: ProviderStage;
  readonly live: boolean;
  readonly displayName: string;
  /** Estimated catalogue cost of one call, millionths of a US dollar. 0 when unknown or free. */
  readonly costMicrosPerCall: number;
}

export interface AttemptRecord {
  readonly stage: ProviderStage;
  readonly providerId: string;
  readonly live: boolean;
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly costMicros: number;
  readonly errorCode: string | null;
}

export type AttemptHook = (attempt: AttemptRecord) => void;

export class ProviderError extends Error {
  readonly code: string;
  readonly providerId: string;
  readonly status: number | null;

  constructor(providerId: string, code: string, message: string, status: number | null = null) {
    super(message);
    this.name = "ProviderError";
    this.providerId = providerId;
    this.code = code;
    this.status = status;
  }
}

export function providerErrorCode(err: unknown): string {
  if (err instanceof ProviderError) return err.code;
  if (err instanceof Error) return err.name === "Error" ? "provider_error" : err.name;
  return "provider_error";
}

// ---------------------------------------------------------------------------
// Stage 1: vision / VLM
// ---------------------------------------------------------------------------

export interface VisionRequest {
  readonly imageBase64?: string;
  readonly imageUrl?: string;
  /** Already-sanitised scraped text or OCR blocks joined by the caller. Never raw hidden DOM. */
  readonly ocrText?: string;
  readonly market: Market;
  readonly priorConfidence?: number;
  readonly promptHint?: string;
}

export interface VisionResult {
  readonly providerId: string;
  readonly live: boolean;
  readonly title: string;
  readonly brand: string | null;
  readonly mpn: string | null;
  readonly gtin: string | null;
  /** 0..1 */
  readonly confidence: number;
  readonly ocrText: string | null;
  readonly category: string | null;
  readonly goodsClassification: "physical_or_out_of_app_service" | "digital_in_app_content" | null;
}

export interface VisionProvider extends ProviderAdapterBase {
  readonly stage: "vision";
  classify(request: VisionRequest): Promise<VisionResult>;
}

export function needsSonnetEscalation(result: Pick<VisionResult, "confidence">): boolean {
  return result.confidence < 0.75;
}

// ---------------------------------------------------------------------------
// Stage 2: visual search
// ---------------------------------------------------------------------------

export interface CropBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface VisualSearchRequest {
  readonly imageUrl?: string;
  readonly imageBase64?: string;
  readonly ocrText?: string;
  readonly queryHint?: string;
  readonly market: Market;
  readonly crop?: CropBox;
  /** Precomputed embedding vector, when the caller already has one (vector-synonym adapter). */
  readonly embedding?: readonly number[];
}

export interface VisualMatch {
  readonly title: string;
  readonly canonicalCheckoutUrl: string | null;
  readonly productImageUrl: string | null;
  readonly priceMinor: number | null;
  readonly currency: string | null;
  readonly sellerName: string | null;
  readonly gtin: string | null;
  readonly mpn: string | null;
}

export interface VisualSearchResult {
  readonly providerId: string;
  readonly live: boolean;
  readonly matches: readonly VisualMatch[];
  readonly ocrText: string | null;
  readonly resolvedQuery: string | null;
}

export interface VisualSearchProvider extends ProviderAdapterBase {
  readonly stage: "visual_search";
  search(request: VisualSearchRequest): Promise<VisualSearchResult>;
}

// ---------------------------------------------------------------------------
// Stage 3: catalog / price feeds
// ---------------------------------------------------------------------------

export interface CatalogFeedRequest {
  readonly gtin: string | null;
  readonly mpn: string | null;
  readonly brand: string | null;
  readonly title: string;
  readonly market: Market;
  readonly postalCode: string;
  readonly currency?: CurrencyCode;
}

export interface CatalogFeedProvider extends ProviderAdapterBase {
  readonly stage: "catalog_feed";
  fetchOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]>;
}

// ---------------------------------------------------------------------------
// Stage 4a: FX
// ---------------------------------------------------------------------------

export interface FxProvider extends ProviderAdapterBase {
  readonly stage: "fx";
  fetchRates(currencies?: readonly string[]): Promise<FxTable>;
}

// ---------------------------------------------------------------------------
// Stage 4b: US tax
// ---------------------------------------------------------------------------

export interface UsTaxRequest {
  readonly zip: string;
  readonly city?: string;
  readonly state?: string;
  readonly amountMinor: number;
  readonly shippingMinor: number;
  readonly currency: string;
  readonly category?: string;
}

export interface UsTaxProvider extends ProviderAdapterBase {
  readonly stage: "us_tax";
  fetchRule(request: UsTaxRequest): Promise<UsZipTaxRule>;
}

// ---------------------------------------------------------------------------
// Stage 5: checkout execution strategy descriptor
// ---------------------------------------------------------------------------

export interface CheckoutDescriptorRequest {
  readonly merchantUrl: string;
  readonly market: Market;
}

export interface CheckoutStrategyDescriptor {
  readonly providerId: string;
  readonly live: boolean;
  readonly strategy: string;
  readonly channel: "ucp" | "crossmint" | "rye" | "evervault_passthrough" | "dry_run";
  /** Always the canonical URL; the affiliate URL is never used here. */
  readonly canonicalCheckoutUrl: string;
  readonly ucpProbeUrl: string | null;
  readonly ucpSupported: boolean;
  readonly checkoutEndpoint: string | null;
  readonly crossmintRequired: boolean;
  readonly dryRun: boolean;
  readonly nextStep: string;
}

export interface CheckoutExecutionProvider extends ProviderAdapterBase {
  readonly stage: "checkout";
  describe(request: CheckoutDescriptorRequest): Promise<CheckoutStrategyDescriptor>;
}

// ---------------------------------------------------------------------------
// Stage 6: deeplink monetisation
// ---------------------------------------------------------------------------

export interface DeeplinkRequest {
  readonly canonicalCheckoutUrl: string;
  readonly affiliateOutboundUrl?: string | null;
  readonly market: Market;
}

export interface DeeplinkResult {
  readonly providerId: string;
  readonly live: boolean;
  readonly canonicalCheckoutUrl: string;
  readonly affiliateOutboundUrl: string | null;
}

export interface DeeplinkProvider extends ProviderAdapterBase {
  readonly stage: "deeplink";
  mint(request: DeeplinkRequest): Promise<DeeplinkResult>;
}

export type AnyProviderAdapter =
  | VisionProvider
  | VisualSearchProvider
  | CatalogFeedProvider
  | FxProvider
  | UsTaxProvider
  | CheckoutExecutionProvider
  | DeeplinkProvider;

