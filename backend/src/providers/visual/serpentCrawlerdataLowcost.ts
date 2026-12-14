import { asRecord, ensureLive, envGet, fetchJson, marketGl, marketCurrency } from "../helpers";
import { ProviderError, type ProviderDeps, type VisualSearchProvider, type VisualSearchRequest, type VisualSearchResult } from "../types";
import { flattenMatches, imageUrlFor, matchFromRecord } from "./visualShared";

export class SerpentCrawlerdataLowcostProvider implements VisualSearchProvider {
  readonly id = "serpent_crawlerdata_lowcost";
  readonly stage = "visual_search" as const;
  readonly displayName = "Serpent Google Lens + CrawlerData all-sellers";
  readonly costMicrosPerCall = 400;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = envGet(deps.env, "SERPENT_API_KEY") !== undefined || envGet(deps.env, "CRAWLERDATA_API_KEY") !== undefined;
  }

  async search(request: VisualSearchRequest): Promise<VisualSearchResult> {
    ensureLive(this.live, this.id);
    const query = request.queryHint ?? request.ocrText;
    const serpentKey = envGet(this.deps.env, "SERPENT_API_KEY");
    if (serpentKey !== undefined) {
      const url = new URL("https://serpentapi.com/search");
      url.searchParams.set("engine", "google_lens");
      url.searchParams.set("gl", marketGl(request.market));
      const imageUrl = imageUrlFor(request);
      if (imageUrl !== null) url.searchParams.set("url", imageUrl);
      if (query) url.searchParams.set("q", query);
      url.searchParams.set("api_key", serpentKey);
      const payload = asRecord(await fetchJson(this.id, this.deps.fetch, url.toString(), { headers: { accept: "application/json" } }));
      const raw = flattenMatches(payload, "visual_matches", "shopping_results", "matches");
      const matches = raw
        .map((m) => matchFromRecord(m, { titleKeys: ["title", "name"], urlKeys: ["link", "url", "product_link"], priceKeys: ["extracted_price", "price"] }))
        .filter((m) => m !== null)
        .map((m) => (m !== null && m.currency === null ? { ...m, currency: marketCurrency(request.market) } : m))
        .filter((m) => m !== null);
      if (matches.length > 0) return { providerId: this.id, live: true, matches, ocrText: request.ocrText ?? null, resolvedQuery: query ?? null };
    }
    const crawlerKey = envGet(this.deps.env, "CRAWLERDATA_API_KEY");
    if (crawlerKey !== undefined && query) {
      const url = new URL("https://api.crawlerdata.com/v1/google/shopping/all-sellers");
      url.searchParams.set("q", query);
      url.searchParams.set("gl", marketGl(request.market));
      const payload = asRecord(
        await fetchJson(this.id, this.deps.fetch, url.toString(), { headers: { "x-api-key": crawlerKey, accept: "application/json" } }),
      );
      const raw = flattenMatches(payload, "sellers", "offers", "results");
      const matches = raw
        .map((m) => matchFromRecord(m, { titleKeys: ["title", "name"], urlKeys: ["url", "link", "product_link"], priceKeys: ["extracted_price", "price", "total"] }))
        .filter((m) => m !== null);
      return { providerId: this.id, live: true, matches, ocrText: request.ocrText ?? null, resolvedQuery: query };
    }
    throw new ProviderError(this.id, "no_matches", "serpent_crawlerdata_lowcost found no matches and no fallback query was available");
  }
}
