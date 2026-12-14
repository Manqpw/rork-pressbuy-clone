import type { BakeoffStage, FxTable, Market, RawVendorOffer, UsZipTaxRule } from "../types/contracts";
import type { Clock, EnvBag, FetchLike } from "../types/ports";
import { AnthropicHaiku55VisionProvider } from "./vision/anthropicHaiku55";
import { AnthropicSonnetEscalationVisionProvider } from "./vision/anthropicSonnetEscalation";
import { OpenAiGpt6LunaVisionProvider } from "./vision/openaiGpt6Luna";
import { RorkGatewayVisionProvider } from "./vision/rorkGateway";
import { BrightDataLensProvider } from "./visual/brightdataLens";
import { Channel3LicensedProvider } from "./visual/channel3Licensed";
import { EbayBrowseImageProvider } from "./visual/ebayBrowseImage";
import { SearchApiLensProvider } from "./visual/searchapiLens";
import { SerpApiEnterpriseProvider } from "./visual/serpapiEnterprise";
import { SerpentCrawlerdataLowcostProvider } from "./visual/serpentCrawlerdataLowcost";
import { VectorSynonymsHybridProvider } from "./visual/vectorSynonymsHybrid";
import {
  AffiliateDirectFeedsProvider,
  AvalaraProvider,
  AwinDeeplinkProvider,
  ButtonDeeplinkProvider,
  Channel3DeeplinkProvider,
  CommissionFactoryDeeplinkProvider,
  CrawlerdataAllSellersProvider,
  CrossmintOnlyProvider,
  DeepscoutEanFreeProvider,
  DryRunCheckoutProvider,
  FirecrawlAlexandriaProvider,
  ImpactDeeplinkProvider,
  LocalZipRulesTaxProvider,
  LogimuAmazonProvider,
  OxylabsAmazonProvider,
  PricesApiIoProvider,
  RbaEcbOpenExchangeRatesProvider,
  RyeOrEvervaultProvider,
  ShopifyGlobalMcpProvider,
  StaticFallbackFxProvider,
  StripeTaxProvider,
  TaxJarProvider,
  UcpThenCrossmintProvider,
  WiseRatesProvider,
} from "./liveAdapters";
import { OfflineCatalogFeedProvider, OfflineDeeplinkProvider, OfflineFxProvider, OfflineUsTaxProvider, OfflineVisionProvider, OfflineVisualSearchProvider } from "./offline/offlineProviders";
import { envGet } from "./helpers";
import type {
  CatalogFeedProvider,
  CatalogFeedRequest,
  CheckoutExecutionProvider,
  DeeplinkProvider,
  FxProvider,
  ProviderDeps,
  UsTaxProvider,
  VisionProvider,
  VisionRequest,
  VisionResult,
  VisualSearchProvider,
  VisualSearchRequest,
  VisualSearchResult,
} from "./types";
import { needsSonnetEscalation, providerErrorCode } from "./types";

export interface ProviderMeta {
  readonly id: string;
  readonly displayName: string;
  readonly stage: BakeoffStage;
  readonly missingEnv: readonly string[];
  readonly listPricePer1kDisplay: string;
  readonly live: boolean;
}

export interface BakeoffAttempt {
  readonly stage: BakeoffStage;
  readonly providerId: string;
  readonly live: boolean;
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly costMicros: number;
  readonly errorCode: string | null;
  readonly resolvedIdentity: string | null;
  readonly bestLandedTotalMinor: number | null;
  readonly offerCount: number;
}

export interface RegistrySelection {
  readonly visionPrimary: string;
  readonly visionFallback: string;
  readonly visualPrimary: string;
  readonly visualFallback: string;
  readonly catalogIds: readonly string[];
  readonly fxPrimary: string;
  readonly taxPrimary: string;
  readonly checkoutStrategy: string;
  readonly deeplinkPrimary: string;
}

function csv(value: string | undefined, fallback: readonly string[]): readonly string[] {
  if (value === undefined || value.trim() === "") return fallback;
  return value.split(",").map((part) => part.trim()).filter((part) => part.length > 0);
}

export function readSelection(env: EnvBag): RegistrySelection {
  return {
    visionPrimary: envGet(env, "VLM_PROVIDER") ?? "anthropic_haiku_5_5",
    visionFallback: envGet(env, "VLM_FALLBACK_PROVIDER") ?? "rork_gateway",
    visualPrimary: envGet(env, "VISUAL_SEARCH_PROVIDER") ?? "searchapi_lens",
    visualFallback: envGet(env, "VISUAL_SEARCH_FALLBACK_PROVIDER") ?? "vector_synonyms_hybrid",
    catalogIds: csv(envGet(env, "CATALOG_FEED_PROVIDERS"), [
      "pricesapi_io",
      "logimu_amazon",
      "shopify_global_mcp",
      "firecrawl_alexandria",
      "deepscout_ean_free",
      "affiliate_direct_feeds",
      "oxylabs_amazon",
      "crawlerdata_all_sellers",
    ]),
    fxPrimary: envGet(env, "FX_PROVIDER") ?? "rba_ecb_openexchangerates",
    taxPrimary: envGet(env, "US_TAX_PROVIDER") ?? "local_zip_rules",
    checkoutStrategy: envGet(env, "CHECKOUT_EXECUTION_STRATEGY") ?? "dry_run",
    deeplinkPrimary: envGet(env, "DEEPLINK_MONETIZATION_PROVIDER") ?? "button",
  };
}

export class ProviderRegistry {
  readonly deps: ProviderDeps;
  readonly selection: RegistrySelection;
  readonly vision: readonly VisionProvider[];
  readonly visual: readonly VisualSearchProvider[];
  readonly catalog: readonly CatalogFeedProvider[];
  readonly fx: readonly FxProvider[];
  readonly tax: readonly UsTaxProvider[];
  readonly checkout: readonly CheckoutExecutionProvider[];
  readonly deeplinks: readonly DeeplinkProvider[];

  constructor(env: EnvBag, fetchFn: FetchLike, clock: Clock) {
    this.deps = { env, fetch: fetchFn, clock };
    this.selection = readSelection(env);
    this.vision = [
      new AnthropicHaiku55VisionProvider(this.deps),
      new OpenAiGpt6LunaVisionProvider(this.deps),
      new AnthropicSonnetEscalationVisionProvider(this.deps),
      new RorkGatewayVisionProvider(this.deps),
    ];
    this.visual = [
      new SearchApiLensProvider(this.deps),
      new VectorSynonymsHybridProvider(this.deps),
      new Channel3LicensedProvider(this.deps),
      new SerpApiEnterpriseProvider(this.deps),
      new SerpentCrawlerdataLowcostProvider(this.deps),
      new BrightDataLensProvider(this.deps),
      new EbayBrowseImageProvider(this.deps),
    ];
    this.catalog = [
      new PricesApiIoProvider(this.deps),
      new LogimuAmazonProvider(this.deps),
      new ShopifyGlobalMcpProvider(this.deps),
      new FirecrawlAlexandriaProvider(this.deps),
      new DeepscoutEanFreeProvider(this.deps),
      new AffiliateDirectFeedsProvider(this.deps),
      new OxylabsAmazonProvider(this.deps),
      new CrawlerdataAllSellersProvider(this.deps),
    ];
    this.fx = [
      new RbaEcbOpenExchangeRatesProvider(this.deps),
      new StaticFallbackFxProvider(),
      new WiseRatesProvider(this.deps),
    ];
    this.tax = [
      new LocalZipRulesTaxProvider(),
      new TaxJarProvider(this.deps),
      new AvalaraProvider(this.deps),
      new StripeTaxProvider(this.deps),
    ];
    this.checkout = [
      new DryRunCheckoutProvider(),
      new UcpThenCrossmintProvider(this.deps),
      new CrossmintOnlyProvider(this.deps),
      new RyeOrEvervaultProvider(this.deps),
    ];
    this.deeplinks = [
      new CommissionFactoryDeeplinkProvider(this.deps),
      new AwinDeeplinkProvider(this.deps),
      new ImpactDeeplinkProvider(this.deps),
      new Channel3DeeplinkProvider(this.deps),
      new ButtonDeeplinkProvider(this.deps),
    ];
  }

  catalogMeta(): ProviderMeta[] {
    const missing: Record<string, readonly string[]> = {
      anthropic_haiku_5_5: ["ANTHROPIC_API_KEY"],
      openai_gpt6_luna: ["OPENAI_API_KEY"],
      anthropic_sonnet_escalation: ["ANTHROPIC_API_KEY"],
      rork_gateway: ["EXPO_PUBLIC_TOOLKIT_URL", "EXPO_PUBLIC_RORK_TOOLKIT_SECRET_KEY"],
      searchapi_lens: ["SEARCHAPI_KEY"],
      vector_synonyms_hybrid: ["TURBOPUFFER_API_KEY"],
      channel3_licensed: ["CHANNEL3_API_KEY"],
      serpapi_enterprise: ["SERPAPI_API_KEY"],
      serpent_crawlerdata_lowcost: ["SERPENT_API_KEY"],
      brightdata_lens: ["BRIGHT_DATA_API_KEY"],
      ebay_browse_image: ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET"],
      pricesapi_io: ["PRICESAPI_API_KEY"],
      logimu_amazon: ["LOGIMU_API_KEY"],
      shopify_global_mcp: ["SHOPIFY_CATALOG_TOKEN"],
      firecrawl_alexandria: ["FIRECRAWL_API_KEY"],
      deepscout_ean_free: ["DEEPSCOUT_API_KEY"],
      affiliate_direct_feeds: ["AFFILIATE_FEED_URL"],
      oxylabs_amazon: ["OXYLABS_USERNAME", "OXYLABS_PASSWORD"],
      crawlerdata_all_sellers: ["CRAWLERDATA_API_KEY"],
      rba_ecb_openexchangerates: ["OPENEXCHANGERATES_APP_ID"],
      static_fallback: [],
      wise_rates: ["WISE_API_TOKEN"],
      local_zip_rules: [],
      taxjar: ["TAXJAR_API_KEY"],
      avalara: ["AVALARA_ACCOUNT_ID", "AVALARA_LICENSE_KEY"],
      stripe_tax: ["STRIPE_SECRET_KEY"],
      dry_run: [],
      ucp_then_crossmint: ["CROSSMINT_API_KEY"],
      crossmint_only: ["CROSSMINT_API_KEY"],
      rye_or_evervault_passthrough: ["RYE_API_KEY"],
      commission_factory: ["COMMISSION_FACTORY_API_KEY"],
      awin: ["AWIN_API_KEY"],
      impact: ["IMPACT_ACCOUNT_SID", "IMPACT_AUTH_TOKEN"],
      channel3_deeplink: ["CHANNEL3_API_KEY"],
      button: ["BUTTON_API_KEY"],
    };
    const prices: Record<string, string> = {
      anthropic_haiku_5_5: "$0.12 / 1,000",
      openai_gpt6_luna: "$0.15 / 1,000",
      anthropic_sonnet_escalation: "$0.40 / 1,000",
      rork_gateway: "$0.12 / 1,000",
      searchapi_lens: "$2.00 / 1,000",
      vector_synonyms_hybrid: "$0.40 / 1,000",
      channel3_licensed: "$3.00 / 1,000",
      serpapi_enterprise: "$5.00 / 1,000",
      serpent_crawlerdata_lowcost: "$0.29 / 1,000",
      brightdata_lens: "$1.50 / 1,000",
      ebay_browse_image: "Included with eBay Browse",
      pricesapi_io: "$1.00 / 1,000",
      logimu_amazon: "$1.80 / 1,000",
      shopify_global_mcp: "$0.40 / 1,000",
      firecrawl_alexandria: "$1.20 / 1,000",
      deepscout_ean_free: "$0.70 / 1,000",
      affiliate_direct_feeds: "$0.20 / 1,000",
      oxylabs_amazon: "$2.20 / 1,000",
      crawlerdata_all_sellers: "$0.90 / 1,000",
      rba_ecb_openexchangerates: "$0.05 / 1,000",
      static_fallback: "Free",
      wise_rates: "$0.04 / 1,000",
      local_zip_rules: "Free",
      taxjar: "$0.30 / 1,000",
      avalara: "$0.35 / 1,000",
      stripe_tax: "$0.28 / 1,000",
      dry_run: "Free",
      ucp_then_crossmint: "Crossmint fee when live",
      crossmint_only: "Crossmint fee when live",
      rye_or_evervault_passthrough: "Provider fee when live",
      commission_factory: "Commission share",
      awin: "Commission share",
      impact: "Commission share",
      channel3_deeplink: "Commission share",
      button: "Commission share",
    };
    const rows: ProviderMeta[] = [];
    const push = (stage: BakeoffStage, id: string, displayName: string, live: boolean) => {
      const required = missing[id] ?? [];
      rows.push({
        id,
        displayName,
        stage,
        missingEnv: live ? [] : required.filter((name) => envGet(this.deps.env, name) === undefined),
        listPricePer1kDisplay: prices[id] ?? "",
        live,
      });
    };
    for (const item of this.vision) push("vision", item.id, item.displayName, item.live);
    for (const item of this.visual) push("visual_search", item.id, item.displayName, item.live);
    for (const item of this.catalog) push("price_feeds", item.id, item.displayName, item.live);
    for (const item of this.fx) push("fx_tax", item.id, item.displayName, item.live);
    for (const item of this.tax) push("fx_tax", item.id, item.displayName, item.live);
    for (const item of this.checkout) push("checkout", item.id, item.displayName, item.live);
    for (const item of this.deeplinks) push("deep_links", item.id, item.displayName, item.live);
    return rows;
  }

  metaFor(stage: BakeoffStage): ProviderMeta[] {
    return this.catalogMeta().filter((item) => item.stage === stage);
  }

  async classifyWithFailover(request: VisionRequest): Promise<VisionResult> {
    const order = [this.selection.visionPrimary, this.selection.visionFallback];
    let lastError: unknown = null;
    for (const id of order) {
      const provider = this.vision.find((item) => item.id === id);
      if (provider === undefined || !provider.live) continue;
      try {
        const result = await provider.classify(request);
        if (needsSonnetEscalation(result)) {
          const sonnet = this.vision.find((item) => item.id === "anthropic_sonnet_escalation");
          if (sonnet?.live) {
            try {
              return await sonnet.classify({ ...request, priorConfidence: result.confidence });
            } catch {
              return result;
            }
          }
        }
        return result;
      } catch (err) {
        lastError = err;
      }
    }
    void lastError;
    return new OfflineVisionProvider().classify(request);
  }

  async searchWithFailover(request: VisualSearchRequest): Promise<VisualSearchResult> {
    const order = [this.selection.visualPrimary, this.selection.visualFallback];
    for (const id of order) {
      const provider = this.visual.find((item) => item.id === id);
      if (provider === undefined || !provider.live) continue;
      try {
        return await provider.search(request);
      } catch {
        // Try the fallback provider next.
      }
    }
    return new OfflineVisualSearchProvider().search(request);
  }

  async fetchCatalogOffers(request: CatalogFeedRequest): Promise<RawVendorOffer[]> {
    const offers: RawVendorOffer[] = [];
    for (const id of this.selection.catalogIds) {
      const provider = this.catalog.find((item) => item.id === id);
      if (provider === undefined || !provider.live) continue;
      try {
        offers.push(...(await provider.fetchOffers(request)));
      } catch {
        // A failed live feed does not stop the others.
      }
    }
    return offers;
  }

  async fetchFx(): Promise<FxTable> {
    const primary = this.fx.find((item) => item.id === this.selection.fxPrimary);
    if (primary?.live) {
      try {
        return await primary.fetchRates(["USD", "AUD", "GBP"]);
      } catch {
        // Fall through to the static table.
      }
    }
    const fallback = this.fx.find((item) => item.id === "static_fallback") ?? new StaticFallbackFxProvider();
    return fallback.fetchRates();
  }

  async fetchUsTax(zip: string, amountMinor: number): Promise<UsZipTaxRule> {
    const primary = this.tax.find((item) => item.id === this.selection.taxPrimary);
    if (primary?.live) {
      try {
        return await primary.fetchRule({
          zip,
          amountMinor,
          shippingMinor: 0,
          currency: "USD",
        });
      } catch {
        // Fall through to local ZIP rules.
      }
    }
    return new LocalZipRulesTaxProvider().fetchRule({
      zip,
      amountMinor,
      shippingMinor: 0,
      currency: "USD",
    });
  }

  checkoutProvider(): CheckoutExecutionProvider {
    return this.checkout.find((item) => item.id === this.selection.checkoutStrategy) ?? new DryRunCheckoutProvider();
  }

  async mintDeeplink(canonicalCheckoutUrl: string, market: Market, affiliateOutboundUrl: string | null): Promise<string> {
    const primary = this.deeplinks.find((item) => item.id === this.selection.deeplinkPrimary);
    if (primary?.live) {
      try {
        const minted = await primary.mint({ canonicalCheckoutUrl, market, affiliateOutboundUrl });
        return minted.affiliateOutboundUrl ?? canonicalCheckoutUrl;
      } catch {
        return canonicalCheckoutUrl;
      }
    }
    const offline = await new OfflineDeeplinkProvider().mint({ canonicalCheckoutUrl, market, affiliateOutboundUrl });
    return offline.affiliateOutboundUrl ?? canonicalCheckoutUrl;
  }

  async scoreCapture(input: {
    readonly title: string;
    readonly market: Market;
    readonly imageBase64?: string;
    readonly ocrText?: string;
    readonly gtin: string | null;
    readonly mpn: string | null;
    readonly brand: string | null;
    readonly postalCode: string;
  }): Promise<BakeoffAttempt[]> {
    const attempts: BakeoffAttempt[] = [];
    const identity = (input.gtin ?? input.mpn ?? input.title).toLowerCase();

    for (const provider of this.vision) {
      const started = this.deps.clock.nowMs();
      if (!provider.live) {
        const offline = await new OfflineVisionProvider().classify({
          imageBase64: input.imageBase64,
          ocrText: input.ocrText ?? input.title,
          market: input.market,
        });
        attempts.push({
          stage: "vision",
          providerId: provider.id,
          live: false,
          ok: true,
          latencyMs: Math.max(1, this.deps.clock.nowMs() - started),
          costMicros: 0,
          errorCode: null,
          resolvedIdentity: (offline.title || identity).toLowerCase(),
          bestLandedTotalMinor: null,
          offerCount: 0,
        });
        continue;
      }
      try {
        const result = await provider.classify({
          imageBase64: input.imageBase64,
          ocrText: input.ocrText ?? input.title,
          market: input.market,
        });
        attempts.push({
          stage: "vision",
          providerId: provider.id,
          live: true,
          ok: true,
          latencyMs: Math.max(1, this.deps.clock.nowMs() - started),
          costMicros: provider.costMicrosPerCall,
          errorCode: null,
          resolvedIdentity: (result.gtin ?? result.mpn ?? result.title).toLowerCase(),
          bestLandedTotalMinor: null,
          offerCount: 0,
        });
      } catch (err) {
        attempts.push({
          stage: "vision",
          providerId: provider.id,
          live: true,
          ok: false,
          latencyMs: Math.max(1, this.deps.clock.nowMs() - started),
          costMicros: provider.costMicrosPerCall,
          errorCode: providerErrorCode(err),
          resolvedIdentity: null,
          bestLandedTotalMinor: null,
          offerCount: 0,
        });
      }
    }

    for (const provider of this.visual) {
      const started = this.deps.clock.nowMs();
      if (!provider.live) {
        const offline = await new OfflineVisualSearchProvider().search({
          imageBase64: input.imageBase64,
          queryHint: input.title,
          market: input.market,
        });
        attempts.push({
          stage: "visual_search",
          providerId: provider.id,
          live: false,
          ok: true,
          latencyMs: Math.max(1, this.deps.clock.nowMs() - started),
          costMicros: 0,
          errorCode: null,
          resolvedIdentity: identity,
          bestLandedTotalMinor: offline.matches[0]?.priceMinor ?? null,
          offerCount: offline.matches.length,
        });
        continue;
      }
      try {
        const result = await provider.search({
          imageBase64: input.imageBase64,
          queryHint: input.title,
          ocrText: input.ocrText,
          market: input.market,
        });
        attempts.push({
          stage: "visual_search",
          providerId: provider.id,
          live: true,
          ok: true,
          latencyMs: Math.max(1, this.deps.clock.nowMs() - started),
          costMicros: provider.costMicrosPerCall,
          errorCode: null,
          resolvedIdentity: identity,
          bestLandedTotalMinor: result.matches[0]?.priceMinor ?? null,
          offerCount: result.matches.length,
        });
      } catch (err) {
        attempts.push({
          stage: "visual_search",
          providerId: provider.id,
          live: true,
          ok: false,
          latencyMs: Math.max(1, this.deps.clock.nowMs() - started),
          costMicros: provider.costMicrosPerCall,
          errorCode: providerErrorCode(err),
          resolvedIdentity: null,
          bestLandedTotalMinor: null,
          offerCount: 0,
        });
      }
    }

    const catalogRequest: CatalogFeedRequest = {
      gtin: input.gtin,
      mpn: input.mpn,
      brand: input.brand,
      title: input.title,
      market: input.market,
      postalCode: input.postalCode,
    };
    for (const provider of this.catalog) {
      const started = this.deps.clock.nowMs();
      if (!provider.live) {
        const offline = await new OfflineCatalogFeedProvider().fetchOffers(catalogRequest);
        attempts.push({
          stage: "price_feeds",
          providerId: provider.id,
          live: false,
          ok: true,
          latencyMs: Math.max(1, this.deps.clock.nowMs() - started),
          costMicros: 0,
          errorCode: null,
          resolvedIdentity: identity,
          bestLandedTotalMinor: offline[0]?.priceStandardMinor ?? null,
          offerCount: offline.length,
        });
        continue;
      }
      try {
        const offers = await provider.fetchOffers(catalogRequest);
        const best = offers.reduce<number | null>((min, offer) => (min === null || offer.priceStandardMinor < min ? offer.priceStandardMinor : min), null);
        attempts.push({
          stage: "price_feeds",
          providerId: provider.id,
          live: true,
          ok: true,
          latencyMs: Math.max(1, this.deps.clock.nowMs() - started),
          costMicros: provider.costMicrosPerCall,
          errorCode: null,
          resolvedIdentity: identity,
          bestLandedTotalMinor: best,
          offerCount: offers.length,
        });
      } catch (err) {
        attempts.push({
          stage: "price_feeds",
          providerId: provider.id,
          live: true,
          ok: false,
          latencyMs: Math.max(1, this.deps.clock.nowMs() - started),
          costMicros: provider.costMicrosPerCall,
          errorCode: providerErrorCode(err),
          resolvedIdentity: null,
          bestLandedTotalMinor: null,
          offerCount: 0,
        });
      }
    }

    for (const provider of this.fx) {
      const started = this.deps.clock.nowMs();
      if (!provider.live) {
        await new OfflineFxProvider().fetchRates();
        attempts.push(simpleAttempt("fx_tax", provider.id, false, true, started, this.deps.clock.nowMs(), 0, null, identity));
        continue;
      }
      try {
        await provider.fetchRates(["USD", "AUD", "GBP"]);
        attempts.push(simpleAttempt("fx_tax", provider.id, true, true, started, this.deps.clock.nowMs(), provider.costMicrosPerCall, null, identity));
      } catch (err) {
        attempts.push(simpleAttempt("fx_tax", provider.id, true, false, started, this.deps.clock.nowMs(), provider.costMicrosPerCall, providerErrorCode(err), null));
      }
    }

    for (const provider of this.tax) {
      const started = this.deps.clock.nowMs();
      if (!provider.live) {
        await new OfflineUsTaxProvider().fetchRule({ zip: input.postalCode, amountMinor: 10000, shippingMinor: 0, currency: "USD" });
        attempts.push(simpleAttempt("fx_tax", provider.id, false, true, started, this.deps.clock.nowMs(), 0, null, identity));
        continue;
      }
      try {
        await provider.fetchRule({ zip: input.postalCode, amountMinor: 10000, shippingMinor: 0, currency: "USD" });
        attempts.push(simpleAttempt("fx_tax", provider.id, true, true, started, this.deps.clock.nowMs(), provider.costMicrosPerCall, null, identity));
      } catch (err) {
        attempts.push(simpleAttempt("fx_tax", provider.id, true, false, started, this.deps.clock.nowMs(), provider.costMicrosPerCall, providerErrorCode(err), null));
      }
    }

    for (const provider of this.checkout) {
      const started = this.deps.clock.nowMs();
      try {
        await provider.describe({ merchantUrl: "https://merchant.example/products/item", market: input.market });
        attempts.push(simpleAttempt("checkout", provider.id, provider.live, true, started, this.deps.clock.nowMs(), provider.live ? provider.costMicrosPerCall : 0, null, identity));
      } catch (err) {
        attempts.push(simpleAttempt("checkout", provider.id, provider.live, false, started, this.deps.clock.nowMs(), provider.costMicrosPerCall, providerErrorCode(err), null));
      }
    }

    for (const provider of this.deeplinks) {
      const started = this.deps.clock.nowMs();
      if (!provider.live) {
        await new OfflineDeeplinkProvider().mint({ canonicalCheckoutUrl: "https://merchant.example/products/item", market: input.market });
        attempts.push(simpleAttempt("deep_links", provider.id, false, true, started, this.deps.clock.nowMs(), 0, null, identity));
        continue;
      }
      try {
        await provider.mint({ canonicalCheckoutUrl: "https://merchant.example/products/item", market: input.market });
        attempts.push(simpleAttempt("deep_links", provider.id, true, true, started, this.deps.clock.nowMs(), provider.costMicrosPerCall, null, identity));
      } catch (err) {
        attempts.push(simpleAttempt("deep_links", provider.id, true, false, started, this.deps.clock.nowMs(), provider.costMicrosPerCall, providerErrorCode(err), null));
      }
    }

    return attempts;
  }
}

function simpleAttempt(
  stage: BakeoffStage,
  providerId: string,
  live: boolean,
  ok: boolean,
  started: number,
  ended: number,
  costMicros: number,
  errorCode: string | null,
  resolvedIdentity: string | null,
): BakeoffAttempt {
  return {
    stage,
    providerId,
    live,
    ok,
    latencyMs: Math.max(1, ended - started),
    costMicros,
    errorCode,
    resolvedIdentity,
    bestLandedTotalMinor: null,
    offerCount: 0,
  };
}
