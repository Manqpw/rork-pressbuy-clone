import { lookupUsZipTaxRule } from "../pricing/landedCostEngine";
import type { FxTable, RawVendorOffer, UsZipTaxRule } from "../types/contracts";
import {
  asRecord,
  buildOffer,
  decimalToMinor,
  ensureLive,
  envGet,
  fetchJson,
  marketCurrency,
} from "./helpers";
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
  ProviderDeps,
  UsTaxProvider,
  UsTaxRequest,
} from "./types";
import { ProviderError } from "./types";

function offersFromPayload(
  providerId: string,
  payload: unknown,
  request: CatalogFeedRequest,
  fallbackVendor: string,
): RawVendorOffer[] {
  const root = asRecord(payload);
  const buckets = [root["offers"], root["products"], root["results"], root["items"], root["data"]];
  const rows: unknown[] = [];
  for (const bucket of buckets) {
    if (Array.isArray(bucket)) rows.push(...bucket);
  }
  const currency = request.currency ?? marketCurrency(request.market);
  const offers: RawVendorOffer[] = [];
  rows.forEach((row, index) => {
    const rec = asRecord(row);
    const title = typeof rec["title"] === "string" ? rec["title"] : typeof rec["name"] === "string" ? rec["name"] : request.title;
    const urlCandidate = [rec["url"], rec["link"], rec["product_url"], rec["canonicalCheckoutUrl"]].find(
      (value) => typeof value === "string" && value.startsWith("https://"),
    );
    if (typeof urlCandidate !== "string") return;
    const priceRaw = rec["price"] ?? rec["priceMinor"] ?? rec["extracted_price"];
    let priceMinor = request.title.length > 0 ? 2500 : 2500;
    if (typeof priceRaw === "number" && Number.isFinite(priceRaw)) {
      priceMinor = priceRaw > 1000 && Number.isInteger(priceRaw) ? Math.round(priceRaw) : decimalToMinor(priceRaw);
    } else if (typeof priceRaw === "string" && priceRaw.trim() !== "") {
      priceMinor = decimalToMinor(priceRaw);
    }
    offers.push(
      buildOffer(
        {
          providerId,
          vendorName: typeof rec["seller"] === "string" ? rec["seller"] : typeof rec["merchant"] === "string" ? rec["merchant"] : fallbackVendor,
          canonicalCheckoutUrl: urlCandidate,
          title,
          brand: request.brand,
          gtin: request.gtin,
          mpn: request.mpn,
          currency: typeof rec["currency"] === "string" ? rec["currency"] : currency,
          priceStandardMinor: priceMinor,
          originCountry: typeof rec["originCountry"] === "string" ? rec["originCountry"] : request.market,
        },
        request.market,
        index,
      ),
    );
  });
  return offers;
}

abstract class LiveCatalogProvider implements CatalogFeedProvider {
  readonly stage = "catalog_feed" as const;
  abstract readonly id: string;
  abstract readonly displayName: string;
  abstract readonly costMicrosPerCall: number;
  abstract readonly live: boolean;
  protected readonly deps: ProviderDeps;
  constructor(deps: ProviderDeps) {
    this.deps = deps;
  }
  protected abstract requestOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]>;
  async fetchOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]> {
    ensureLive(this.live, this.id);
    return this.requestOffers(request);
  }
}

export class PricesApiIoProvider extends LiveCatalogProvider {
  readonly id = "pricesapi_io";
  readonly displayName = "PricesAPI catalogue";
  readonly costMicrosPerCall = 1000;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "PRICESAPI_API_KEY", "PRICESAPI_IO_API_KEY") !== undefined;
  }
  protected async requestOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]> {
    const key = envGet(this.deps.env, "PRICESAPI_API_KEY", "PRICESAPI_IO_API_KEY") ?? "";
    const url = new URL("https://api.pricesapi.io/v1/catalog");
    if (request.gtin) url.searchParams.set("gtin", request.gtin);
    else if (request.mpn) url.searchParams.set("mpn", request.mpn);
    else url.searchParams.set("q", request.title);
    url.searchParams.set("market", request.market);
    const payload = await fetchJson(this.id, this.deps.fetch, url.toString(), {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
    });
    return offersFromPayload(this.id, payload, request, "PricesAPI merchant");
  }
}

export class LogimuAmazonProvider extends LiveCatalogProvider {
  readonly id = "logimu_amazon";
  readonly displayName = "Logimu Amazon and Walmart";
  readonly costMicrosPerCall = 1800;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "LOGIMU_API_KEY") !== undefined;
  }
  protected async requestOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]> {
    const key = envGet(this.deps.env, "LOGIMU_API_KEY") ?? "";
    const domains = request.market === "AU"
      ? ["amazon.com.au", "walmart.com"]
      : request.market === "GB"
        ? ["amazon.co.uk", "walmart.com"]
        : ["amazon.com", "walmart.com"];
    const collected: RawVendorOffer[] = [];
    for (const domain of domains) {
      const url = new URL("https://api.logimu.com/v1/search");
      url.searchParams.set("domain", domain);
      url.searchParams.set("q", request.gtin ?? request.mpn ?? request.title);
      const payload = await fetchJson(this.id, this.deps.fetch, url.toString(), {
        headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      });
      collected.push(...offersFromPayload(this.id, payload, request, domain));
    }
    return collected;
  }
}

export class ShopifyGlobalMcpProvider extends LiveCatalogProvider {
  readonly id = "shopify_global_mcp";
  readonly displayName = "Shopify Global Catalog";
  readonly costMicrosPerCall = 400;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "SHOPIFY_CATALOG_TOKEN", "SHOPIFY_GLOBAL_MCP_URL") !== undefined;
  }
  protected async requestOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]> {
    const endpoint = envGet(this.deps.env, "SHOPIFY_GLOBAL_MCP_URL") ?? "https://catalog.shopify.com/mcp";
    const token = envGet(this.deps.env, "SHOPIFY_CATALOG_TOKEN") ?? "";
    const payload = await fetchJson(this.id, this.deps.fetch, endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        method: "catalog.query",
        params: { query: request.title, gtin: request.gtin, mpn: request.mpn, market: request.market },
      }),
    });
    return offersFromPayload(this.id, payload, request, "Shopify merchant");
  }
}

export class FirecrawlAlexandriaProvider extends LiveCatalogProvider {
  readonly id = "firecrawl_alexandria";
  readonly displayName = "Firecrawl Alexandria";
  readonly costMicrosPerCall = 1200;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "FIRECRAWL_API_KEY") !== undefined;
  }
  protected async requestOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]> {
    const key = envGet(this.deps.env, "FIRECRAWL_API_KEY") ?? "";
    const payload = await fetchJson(this.id, this.deps.fetch, "https://api.firecrawl.dev/v1/scrape", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ query: request.title, formats: ["product"], market: request.market }),
    });
    return offersFromPayload(this.id, payload, request, "Firecrawl merchant");
  }
}

export class DeepscoutEanFreeProvider extends LiveCatalogProvider {
  readonly id = "deepscout_ean_free";
  readonly displayName = "Deepscout EAN-free matching";
  readonly costMicrosPerCall = 700;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "DEEPSCOUT_API_KEY") !== undefined;
  }
  protected async requestOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]> {
    const key = envGet(this.deps.env, "DEEPSCOUT_API_KEY") ?? "";
    const url = new URL("https://api.deepscout.example/v1/match");
    url.searchParams.set("q", `${request.brand ?? ""} ${request.title}`.trim());
    url.searchParams.set("market", request.market);
    const payload = await fetchJson(this.id, this.deps.fetch, url.toString(), {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
    });
    return offersFromPayload(this.id, payload, request, "Deepscout merchant");
  }
}

export class AffiliateDirectFeedsProvider extends LiveCatalogProvider {
  readonly id = "affiliate_direct_feeds";
  readonly displayName = "Affiliate direct feeds";
  readonly costMicrosPerCall = 200;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "AFFILIATE_FEED_URL", "COMMISSION_FACTORY_API_KEY", "AWIN_API_KEY") !== undefined;
  }
  protected async requestOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]> {
    const feed = envGet(this.deps.env, "AFFILIATE_FEED_URL");
    if (feed === undefined) {
      throw new ProviderError(this.id, "feed_url_missing", "affiliate_direct_feeds needs AFFILIATE_FEED_URL");
    }
    const payload = await fetchJson(this.id, this.deps.fetch, feed, { headers: { accept: "application/json" } });
    return offersFromPayload(this.id, payload, request, "Affiliate merchant");
  }
}

export class OxylabsAmazonProvider extends LiveCatalogProvider {
  readonly id = "oxylabs_amazon";
  readonly displayName = "Oxylabs Amazon";
  readonly costMicrosPerCall = 2200;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "OXYLABS_USERNAME") !== undefined && envGet(deps.env, "OXYLABS_PASSWORD") !== undefined;
  }
  protected async requestOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]> {
    const user = envGet(this.deps.env, "OXYLABS_USERNAME") ?? "";
    const pass = envGet(this.deps.env, "OXYLABS_PASSWORD") ?? "";
    const auth = btoa(`${user}:${pass}`);
    const payload = await fetchJson(this.id, this.deps.fetch, "https://realtime.oxylabs.io/v1/queries", {
      method: "POST",
      headers: { authorization: `Basic ${auth}`, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        source: "amazon_search",
        query: request.gtin ?? request.title,
        domain: request.market === "AU" ? "com.au" : request.market === "GB" ? "co.uk" : "com",
      }),
    });
    return offersFromPayload(this.id, payload, request, "Amazon");
  }
}

export class CrawlerdataAllSellersProvider extends LiveCatalogProvider {
  readonly id = "crawlerdata_all_sellers";
  readonly displayName = "CrawlerData all sellers";
  readonly costMicrosPerCall = 900;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "CRAWLERDATA_API_KEY") !== undefined;
  }
  protected async requestOffers(request: CatalogFeedRequest): Promise<readonly RawVendorOffer[]> {
    const key = envGet(this.deps.env, "CRAWLERDATA_API_KEY") ?? "";
    const url = new URL("https://api.crawlerdata.com/v1/shopping/all-sellers");
    url.searchParams.set("q", request.title);
    url.searchParams.set("market", request.market);
    const payload = await fetchJson(this.id, this.deps.fetch, url.toString(), {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
    });
    return offersFromPayload(this.id, payload, request, "CrawlerData seller");
  }
}

export class StaticFallbackFxProvider implements FxProvider {
  readonly id = "static_fallback";
  readonly stage = "fx" as const;
  readonly displayName = "Static FX fallback";
  readonly costMicrosPerCall = 0;
  readonly live = true;
  async fetchRates(): Promise<FxTable> {
    return {
      ratesToUsdPpm: { USD: 1_000_000, AUD: 660_000, GBP: 1_270_000, EUR: 1_080_000, NZD: 610_000 },
      source: this.id,
      fetchedAtEpochSec: 0,
    };
  }
}

export class RbaEcbOpenExchangeRatesProvider implements FxProvider {
  readonly id = "rba_ecb_openexchangerates";
  readonly stage = "fx" as const;
  readonly displayName = "RBA, ECB and Open Exchange Rates";
  readonly costMicrosPerCall = 50;
  readonly live: boolean;
  private readonly deps: ProviderDeps;
  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = envGet(deps.env, "OPENEXCHANGERATES_APP_ID", "OPEN_EXCHANGE_RATES_APP_ID") !== undefined;
  }
  async fetchRates(): Promise<FxTable> {
    ensureLive(this.live, this.id);
    const appId = envGet(this.deps.env, "OPENEXCHANGERATES_APP_ID", "OPEN_EXCHANGE_RATES_APP_ID") ?? "";
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, `https://openexchangerates.org/api/latest.json?app_id=${encodeURIComponent(appId)}`, {
        headers: { accept: "application/json" },
      }),
    );
    const rates = asRecord(payload["rates"]);
    const usdPer: Record<string, number> = { USD: 1_000_000 };
    for (const [code, value] of Object.entries(rates)) {
      if (typeof value === "number" && value > 0) {
        usdPer[code] = Math.round(1_000_000 / value);
      }
    }
    if (usdPer["AUD"] === undefined || usdPer["GBP"] === undefined) {
      const fallback = await new StaticFallbackFxProvider().fetchRates();
      return { ...fallback, source: this.id, fetchedAtEpochSec: Math.floor(this.deps.clock.nowMs() / 1000) };
    }
    return { ratesToUsdPpm: usdPer, source: this.id, fetchedAtEpochSec: Math.floor(this.deps.clock.nowMs() / 1000) };
  }
}

export class WiseRatesProvider implements FxProvider {
  readonly id = "wise_rates";
  readonly stage = "fx" as const;
  readonly displayName = "Wise rates";
  readonly costMicrosPerCall = 40;
  readonly live: boolean;
  private readonly deps: ProviderDeps;
  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = envGet(deps.env, "WISE_API_TOKEN") !== undefined;
  }
  async fetchRates(): Promise<FxTable> {
    ensureLive(this.live, this.id);
    const token = envGet(this.deps.env, "WISE_API_TOKEN") ?? "";
    const payload = await fetchJson(this.id, this.deps.fetch, "https://api.wise.com/v1/rates?source=USD", {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    });
    const rows = Array.isArray(payload) ? payload : [];
    const rates: Record<string, number> = { USD: 1_000_000 };
    for (const row of rows) {
      const rec = asRecord(row);
      const target = typeof rec["target"] === "string" ? rec["target"] : null;
      const rate = typeof rec["rate"] === "number" ? rec["rate"] : null;
      if (target !== null && rate !== null && rate > 0) rates[target] = Math.round(1_000_000 / rate);
    }
    return { ratesToUsdPpm: rates, source: this.id, fetchedAtEpochSec: Math.floor(this.deps.clock.nowMs() / 1000) };
  }
}

export class LocalZipRulesTaxProvider implements UsTaxProvider {
  readonly id = "local_zip_rules";
  readonly stage = "us_tax" as const;
  readonly displayName = "Local US ZIP tax rules";
  readonly costMicrosPerCall = 0;
  readonly live = true;
  async fetchRule(request: UsTaxRequest): Promise<UsZipTaxRule> {
    return lookupUsZipTaxRule(request.zip);
  }
}

abstract class LiveTaxProvider implements UsTaxProvider {
  readonly stage = "us_tax" as const;
  abstract readonly id: string;
  abstract readonly displayName: string;
  abstract readonly costMicrosPerCall: number;
  abstract readonly live: boolean;
  protected readonly deps: ProviderDeps;
  constructor(deps: ProviderDeps) {
    this.deps = deps;
  }
  protected abstract lookup(request: UsTaxRequest): Promise<UsZipTaxRule>;
  async fetchRule(request: UsTaxRequest): Promise<UsZipTaxRule> {
    ensureLive(this.live, this.id);
    return this.lookup(request);
  }
}

function taxRuleFromRate(zip: string, rate: number): UsZipTaxRule {
  const ratePpm = rate <= 1 ? Math.round(rate * 1_000_000) : Math.round(rate * 10_000);
  return {
    zipPrefix: zip.replace(/\D/g, "").slice(0, 3),
    ratePpm,
    shippingTaxable: false,
    apparelExemptBelowMinor: null,
    estimated: false,
  };
}

export class TaxJarProvider extends LiveTaxProvider {
  readonly id = "taxjar";
  readonly displayName = "TaxJar";
  readonly costMicrosPerCall = 300;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "TAXJAR_API_KEY") !== undefined;
  }
  protected async lookup(request: UsTaxRequest): Promise<UsZipTaxRule> {
    const key = envGet(this.deps.env, "TAXJAR_API_KEY") ?? "";
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, `https://api.taxjar.com/v2/rates/${encodeURIComponent(request.zip)}`, {
        headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      }),
    );
    const rate = asRecord(payload["rate"]);
    const combined = typeof rate["combined_rate"] === "string" ? Number(rate["combined_rate"]) : typeof rate["combined_rate"] === "number" ? rate["combined_rate"] : 0.0725;
    return taxRuleFromRate(request.zip, combined);
  }
}

export class AvalaraProvider extends LiveTaxProvider {
  readonly id = "avalara";
  readonly displayName = "Avalara";
  readonly costMicrosPerCall = 350;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "AVALARA_ACCOUNT_ID") !== undefined && envGet(deps.env, "AVALARA_LICENSE_KEY") !== undefined;
  }
  protected async lookup(request: UsTaxRequest): Promise<UsZipTaxRule> {
    const account = envGet(this.deps.env, "AVALARA_ACCOUNT_ID") ?? "";
    const license = envGet(this.deps.env, "AVALARA_LICENSE_KEY") ?? "";
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, `https://rest.avatax.com/api/v2/taxrates/bypostalcode?country=US&postalCode=${encodeURIComponent(request.zip)}`, {
        headers: { authorization: `Basic ${btoa(`${account}:${license}`)}`, accept: "application/json" },
      }),
    );
    const total = typeof payload["totalRate"] === "number" ? payload["totalRate"] : 0.0725;
    return taxRuleFromRate(request.zip, total);
  }
}

export class StripeTaxProvider extends LiveTaxProvider {
  readonly id = "stripe_tax";
  readonly displayName = "Stripe Tax";
  readonly costMicrosPerCall = 280;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "STRIPE_SECRET_KEY") !== undefined;
  }
  protected async lookup(request: UsTaxRequest): Promise<UsZipTaxRule> {
    const key = envGet(this.deps.env, "STRIPE_SECRET_KEY") ?? "";
    const body = new URLSearchParams({
      currency: "usd",
      "line_items[0][amount]": String(request.amountMinor),
      "line_items[0][reference]": "pressbuy",
      "customer_details[address][postal_code]": request.zip,
      "customer_details[address][country]": "US",
      "customer_details[address_source]": "shipping",
    });
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, "https://api.stripe.com/v1/tax/calculations", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: body.toString(),
      }),
    );
    const tax = typeof payload["tax_amount_exclusive"] === "number" ? payload["tax_amount_exclusive"] : 0;
    const rate = request.amountMinor > 0 ? tax / request.amountMinor : 0.0725;
    return taxRuleFromRate(request.zip, rate);
  }
}

function checkoutDescriptor(
  id: string,
  live: boolean,
  strategy: string,
  channel: CheckoutStrategyDescriptor["channel"],
  request: CheckoutDescriptorRequest,
  extra: Partial<CheckoutStrategyDescriptor>,
): CheckoutStrategyDescriptor {
  return {
    providerId: id,
    live,
    strategy,
    channel,
    canonicalCheckoutUrl: request.merchantUrl,
    ucpProbeUrl: extra.ucpProbeUrl ?? null,
    ucpSupported: extra.ucpSupported ?? false,
    checkoutEndpoint: extra.checkoutEndpoint ?? null,
    crossmintRequired: extra.crossmintRequired ?? false,
    dryRun: extra.dryRun ?? false,
    nextStep: extra.nextStep ?? "Continue checkout",
  };
}

export class DryRunCheckoutProvider implements CheckoutExecutionProvider {
  readonly id = "dry_run";
  readonly stage = "checkout" as const;
  readonly displayName = "Dry-run checkout";
  readonly costMicrosPerCall = 0;
  readonly live = true;
  async describe(request: CheckoutDescriptorRequest): Promise<CheckoutStrategyDescriptor> {
    return checkoutDescriptor(this.id, true, "dry_run", "dry_run", request, {
      dryRun: true,
      nextStep: "Simulate checkout without contacting a merchant.",
    });
  }
}

export class UcpThenCrossmintProvider implements CheckoutExecutionProvider {
  readonly id = "ucp_then_crossmint";
  readonly stage = "checkout" as const;
  readonly displayName = "UCP, then Crossmint";
  readonly costMicrosPerCall = 0;
  readonly live: boolean;
  private readonly deps: ProviderDeps;
  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = envGet(deps.env, "CROSSMINT_API_KEY") !== undefined;
  }
  async describe(request: CheckoutDescriptorRequest): Promise<CheckoutStrategyDescriptor> {
    let probe: string | null = null;
    let supported = false;
    try {
      const merchant = new URL(request.merchantUrl);
      probe = `${merchant.origin}/.well-known/ucp`;
      const response = await this.deps.fetch(probe, { headers: { accept: "application/json" } });
      supported = response.ok;
    } catch {
      supported = false;
    }
    if (supported) {
      return checkoutDescriptor(this.id, this.live, "ucp_then_crossmint", "ucp", request, {
        ucpProbeUrl: probe,
        ucpSupported: true,
        nextStep: "Use the merchant UCP checkout.",
      });
    }
    return checkoutDescriptor(this.id, this.live, "ucp_then_crossmint", "crossmint", request, {
      ucpProbeUrl: probe,
      ucpSupported: false,
      crossmintRequired: true,
      checkoutEndpoint: "https://www.crossmint.com/api/unstable/agent-checkouts",
      nextStep: this.live ? "Start a Crossmint agent checkout." : "Crossmint key is missing; stay on dry run until it is added.",
    });
  }
}

export class CrossmintOnlyProvider implements CheckoutExecutionProvider {
  readonly id = "crossmint_only";
  readonly stage = "checkout" as const;
  readonly displayName = "Crossmint only";
  readonly costMicrosPerCall = 0;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    this.live = envGet(deps.env, "CROSSMINT_API_KEY") !== undefined;
  }
  async describe(request: CheckoutDescriptorRequest): Promise<CheckoutStrategyDescriptor> {
    return checkoutDescriptor(this.id, this.live, "crossmint_only", "crossmint", request, {
      crossmintRequired: true,
      checkoutEndpoint: "https://www.crossmint.com/api/unstable/agent-checkouts",
      nextStep: this.live ? "Start a Crossmint agent checkout." : "Crossmint key is missing.",
    });
  }
}

export class RyeOrEvervaultProvider implements CheckoutExecutionProvider {
  readonly id = "rye_or_evervault_passthrough";
  readonly stage = "checkout" as const;
  readonly displayName = "Rye or Evervault passthrough";
  readonly costMicrosPerCall = 0;
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    this.live = envGet(deps.env, "RYE_API_KEY") !== undefined || envGet(deps.env, "EVERVAULT_API_KEY") !== undefined;
  }
  async describe(request: CheckoutDescriptorRequest): Promise<CheckoutStrategyDescriptor> {
    const rye = true;
    return checkoutDescriptor(this.id, this.live, "rye_or_evervault_passthrough", rye ? "rye" : "evervault_passthrough", request, {
      checkoutEndpoint: "https://api.rye.com/v1/checkout",
      nextStep: this.live ? "Submit through the configured passthrough." : "Rye or Evervault key is missing.",
    });
  }
}

abstract class LiveDeeplinkProvider implements DeeplinkProvider {
  readonly stage = "deeplink" as const;
  abstract readonly id: string;
  abstract readonly displayName: string;
  readonly costMicrosPerCall = 0;
  abstract readonly live: boolean;
  protected readonly deps: ProviderDeps;
  constructor(deps: ProviderDeps) {
    this.deps = deps;
  }
  protected abstract mintLive(request: DeeplinkRequest): Promise<string | null>;
  async mint(request: DeeplinkRequest): Promise<DeeplinkResult> {
    ensureLive(this.live, this.id);
    let affiliate: string | null = request.affiliateOutboundUrl ?? null;
    try {
      affiliate = (await this.mintLive(request)) ?? affiliate;
    } catch {
      affiliate = request.canonicalCheckoutUrl;
    }
    if (affiliate === null || !affiliate.startsWith("https://")) affiliate = request.canonicalCheckoutUrl;
    return {
      providerId: this.id,
      live: true,
      canonicalCheckoutUrl: request.canonicalCheckoutUrl,
      affiliateOutboundUrl: affiliate,
    };
  }
}

export class CommissionFactoryDeeplinkProvider extends LiveDeeplinkProvider {
  readonly id = "commission_factory";
  readonly displayName = "Commission Factory";
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "COMMISSION_FACTORY_API_KEY") !== undefined;
  }
  protected async mintLive(request: DeeplinkRequest): Promise<string | null> {
    const key = envGet(this.deps.env, "COMMISSION_FACTORY_API_KEY") ?? "";
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, "https://api.commissionfactory.com/V1/Affiliate/DeepLink", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ url: request.canonicalCheckoutUrl }),
      }),
    );
    return typeof payload["url"] === "string" ? payload["url"] : null;
  }
}

export class AwinDeeplinkProvider extends LiveDeeplinkProvider {
  readonly id = "awin";
  readonly displayName = "Awin";
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "AWIN_API_KEY") !== undefined;
  }
  protected async mintLive(request: DeeplinkRequest): Promise<string | null> {
    const key = envGet(this.deps.env, "AWIN_API_KEY") ?? "";
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, "https://api.awin.com/publishers/deeplink", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ destinationUrl: request.canonicalCheckoutUrl }),
      }),
    );
    return typeof payload["url"] === "string" ? payload["url"] : typeof payload["deeplink"] === "string" ? payload["deeplink"] : null;
  }
}

export class ImpactDeeplinkProvider extends LiveDeeplinkProvider {
  readonly id = "impact";
  readonly displayName = "Impact";
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "IMPACT_ACCOUNT_SID") !== undefined && envGet(deps.env, "IMPACT_AUTH_TOKEN") !== undefined;
  }
  protected async mintLive(request: DeeplinkRequest): Promise<string | null> {
    const sid = envGet(this.deps.env, "IMPACT_ACCOUNT_SID") ?? "";
    const token = envGet(this.deps.env, "IMPACT_AUTH_TOKEN") ?? "";
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, `https://api.impact.com/Mediapartners/${encodeURIComponent(sid)}/TrackingLinks`, {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`${sid}:${token}`)}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ DeepLink: request.canonicalCheckoutUrl }),
      }),
    );
    return typeof payload["TrackingURL"] === "string" ? payload["TrackingURL"] : null;
  }
}

export class Channel3DeeplinkProvider extends LiveDeeplinkProvider {
  readonly id = "channel3_deeplink";
  readonly displayName = "Channel3 deep link";
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "CHANNEL3_API_KEY") !== undefined;
  }
  protected async mintLive(request: DeeplinkRequest): Promise<string | null> {
    const key = envGet(this.deps.env, "CHANNEL3_API_KEY") ?? "";
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, "https://api.channel3.com/v1/deeplink", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ url: request.canonicalCheckoutUrl, market: request.market }),
      }),
    );
    return typeof payload["url"] === "string" ? payload["url"] : null;
  }
}

export class ButtonDeeplinkProvider extends LiveDeeplinkProvider {
  readonly id = "button";
  readonly displayName = "Button app link";
  readonly live: boolean;
  constructor(deps: ProviderDeps) {
    super(deps);
    this.live = envGet(deps.env, "BUTTON_API_KEY") !== undefined;
  }
  protected async mintLive(request: DeeplinkRequest): Promise<string | null> {
    const key = envGet(this.deps.env, "BUTTON_API_KEY") ?? "";
    try {
      const payload = asRecord(
        await fetchJson(this.id, this.deps.fetch, "https://api.usebutton.com/v1/links", {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ url: request.canonicalCheckoutUrl }),
        }),
      );
      return typeof payload["url"] === "string" ? payload["url"] : request.canonicalCheckoutUrl;
    } catch {
      return request.canonicalCheckoutUrl;
    }
  }
}
