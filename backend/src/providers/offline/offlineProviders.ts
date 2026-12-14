import type { FxTable, RawVendorOffer, UsZipTaxRule } from "../../types/contracts";
import { buildOffer, fnv1a } from "../helpers";
import type {
  CatalogFeedProvider,
  CatalogFeedRequest,
  CheckoutDescriptorRequest,
  CheckoutExecutionProvider,
  CheckoutStrategyDescriptor,
  DeeplinkProvider,
  DeeplinkRequest,
  DeeplinkResult,
  FxProvider,
  UsTaxProvider,
  UsTaxRequest,
  VisionProvider,
  VisionRequest,
  VisionResult,
  VisualSearchProvider,
  VisualSearchRequest,
  VisualSearchResult,
} from "../types";

export const OFFLINE_ID_PREFIX = "offline_";

function seedText(parts: readonly (string | null | undefined)[]): string {
  return parts.map((p) => p ?? "").join("|");
}

export class OfflineVisionProvider implements VisionProvider {
  readonly id = "offline_vision";
  readonly stage = "vision" as const;
  readonly live = false;
  readonly displayName = "Offline vision stand-in";
  readonly costMicrosPerCall = 0;

  async classify(request: VisionRequest): Promise<VisionResult> {
    const seed = fnv1a(seedText([request.imageBase64?.slice(0, 256), request.imageUrl, request.ocrText, request.market]));
    const ocr = request.ocrText?.trim();
    const title = ocr && ocr.length > 0 ? ocr.slice(0, 80) : `Offline product ${seed.toString(36)}`;
    return {
      providerId: this.id,
      live: false,
      title,
      brand: null,
      mpn: null,
      gtin: null,
      confidence: 0.5,
      ocrText: request.ocrText ?? null,
      category: null,
      goodsClassification: "physical_or_out_of_app_service",
    };
  }
}

export class OfflineVisualSearchProvider implements VisualSearchProvider {
  readonly id = "offline_visual_search";
  readonly stage = "visual_search" as const;
  readonly live = false;
  readonly displayName = "Offline visual-search stand-in";
  readonly costMicrosPerCall = 0;

  async search(request: VisualSearchRequest): Promise<VisualSearchResult> {
    const seed = fnv1a(seedText([request.imageUrl, request.imageBase64?.slice(0, 256), request.queryHint, request.market]));
    const query = request.queryHint ?? request.ocrText ?? `offline item ${seed.toString(36)}`;
    return {
      providerId: this.id,
      live: false,
      matches: [
        {
          title: `Offline match for ${query}`,
          canonicalCheckoutUrl: `https://offline.invalid/products/${seed.toString(36)}`,
          productImageUrl: request.imageUrl ?? null,
          priceMinor: null,
          currency: null,
          sellerName: "Offline stand-in",
          gtin: null,
          mpn: null,
        },
      ],
      ocrText: request.ocrText ?? null,
      resolvedQuery: query,
    };
  }
}

export class OfflineCatalogFeedProvider implements CatalogFeedProvider {
  readonly id = "offline_catalog_feed";
  readonly stage = "catalog_feed" as const;
  readonly live = false;
  readonly displayName = "Offline catalog stand-in";
  readonly costMicrosPerCall = 0;

  async fetchOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]> {
    const seed = fnv1a(seedText([request.gtin, request.mpn, request.brand, request.title, request.market]));
    const priceMinor = 1000 + (seed % 49000);
    const currency = request.currency ?? (request.market === "AU" ? "AUD" : request.market === "GB" ? "GBP" : "USD");
    const offer = buildOffer(
      {
        providerId: this.id,
        vendorName: "Offline catalogue stand-in",
        canonicalCheckoutUrl: `https://offline.invalid/products/${seed.toString(36)}`,
        title: request.title || "Offline product",
        brand: request.brand,
        gtin: request.gtin,
        mpn: request.mpn,
        currency,
        priceStandardMinor: priceMinor,
        shippingMinor: 0,
      },
      request.market,
      0,
    );
    return [offer];
  }
}

export class OfflineFxProvider implements FxProvider {
  readonly id = "offline_fx";
  readonly stage = "fx" as const;
  readonly live = false;
  readonly displayName = "Offline FX stand-in";
  readonly costMicrosPerCall = 0;

  async fetchRates(_currencies?: readonly string[]): Promise<FxTable> {
    return {
      ratesToUsdPpm: { USD: 1_000_000, AUD: 660_000, GBP: 1_270_000, EUR: 1_080_000 },
      source: this.id,
      fetchedAtEpochSec: 0,
    };
  }
}

export class OfflineUsTaxProvider implements UsTaxProvider {
  readonly id = "offline_us_tax";
  readonly stage = "us_tax" as const;
  readonly live = false;
  readonly displayName = "Offline US-tax stand-in";
  readonly costMicrosPerCall = 0;

  async fetchRule(_request: UsTaxRequest): Promise<UsZipTaxRule> {
    return {
      zipPrefix: "",
      ratePpm: 72_500,
      shippingTaxable: true,
      apparelExemptBelowMinor: null,
      estimated: true,
    };
  }
}

export class OfflineCheckoutProvider implements CheckoutExecutionProvider {
  readonly id = "offline_checkout";
  readonly stage = "checkout" as const;
  readonly live = false;
  readonly displayName = "Offline checkout stand-in";
  readonly costMicrosPerCall = 0;

  async describe(request: CheckoutDescriptorRequest): Promise<CheckoutStrategyDescriptor> {
    return {
      providerId: this.id,
      live: false,
      strategy: this.id,
      channel: "dry_run",
      canonicalCheckoutUrl: request.merchantUrl,
      ucpProbeUrl: null,
      ucpSupported: false,
      checkoutEndpoint: null,
      crossmintRequired: false,
      dryRun: true,
      nextStep: "Offline stand-in: no merchant is contacted.",
    };
  }
}

export class OfflineDeeplinkProvider implements DeeplinkProvider {
  readonly id = "offline_deeplink";
  readonly stage = "deeplink" as const;
  readonly live = false;
  readonly displayName = "Offline deeplink stand-in";
  readonly costMicrosPerCall = 0;

  async mint(request: DeeplinkRequest): Promise<DeeplinkResult> {
    return {
      providerId: this.id,
      live: false,
      canonicalCheckoutUrl: request.canonicalCheckoutUrl,
      affiliateOutboundUrl: request.canonicalCheckoutUrl,
    };
  }
}

export function offlineProviderForStage(stage: string): import("../types").AnyProviderAdapter {
  switch (stage) {
    case "vision":
      return new OfflineVisionProvider();
    case "visual_search":
      return new OfflineVisualSearchProvider();
    case "catalog_feed":
      return new OfflineCatalogFeedProvider();
    case "fx":
      return new OfflineFxProvider();
    case "us_tax":
      return new OfflineUsTaxProvider();
    case "checkout":
      return new OfflineCheckoutProvider();
    case "deeplink":
      return new OfflineDeeplinkProvider();
    default:
      return new OfflineVisionProvider();
  }
}

export const ALL_OFFLINE_PROVIDERS: readonly import("../types").AnyProviderAdapter[] = [
  new OfflineVisionProvider(),
  new OfflineVisualSearchProvider(),
  new OfflineCatalogFeedProvider(),
  new OfflineFxProvider(),
  new OfflineUsTaxProvider(),
  new OfflineCheckoutProvider(),
  new OfflineDeeplinkProvider(),
];
