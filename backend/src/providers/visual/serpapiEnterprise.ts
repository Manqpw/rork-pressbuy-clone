import { asRecord, ensureLive, envGet, fetchJson, keyOrThrow, marketGl, marketCurrency } from "../helpers";
import type { ProviderDeps, VisualSearchProvider, VisualSearchRequest, VisualSearchResult } from "../types";
import { flattenMatches, imageUrlFor, matchFromRecord } from "./visualShared";

export class SerpApiEnterpriseProvider implements VisualSearchProvider {
  readonly id = "serpapi_enterprise";
  readonly stage = "visual_search" as const;
  readonly displayName = "SerpApi enterprise Google Lens";
  readonly costMicrosPerCall = 2500;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = envGet(deps.env, "SERPAPI_API_KEY") !== undefined;
  }

  async search(request: VisualSearchRequest): Promise<VisualSearchResult> {
    ensureLive(this.live, this.id);
    const apiKey = keyOrThrow(this.deps.env, this.id, "SERPAPI_API_KEY");
    const lens = new URL("https://serpapi.com/search.json");
    lens.searchParams.set("engine", "google_lens");
    lens.searchParams.set("gl", marketGl(request.market));
    const imageUrl = imageUrlFor(request);
    if (imageUrl !== null) lens.searchParams.set("url", imageUrl);
    if (request.ocrText) lens.searchParams.set("q", request.ocrText);
    lens.searchParams.set("api_key", apiKey);
    const payload = asRecord(await fetchJson(this.id, this.deps.fetch, lens.toString(), { headers: { accept: "application/json" } }));
    const raw = flattenMatches(payload, "visual_matches", "knowledge_graph", "matches");
    let matches = raw
      .map((m) => matchFromRecord(m, { titleKeys: ["title", "name"], urlKeys: ["link", "url", "product_link"], priceKeys: ["extracted_price", "price"] }))
      .filter((m) => m !== null)
      .map((m) => (m !== null && m.currency === null ? { ...m, currency: marketCurrency(request.market) } : m))
      .filter((m) => m !== null);
    if (matches.length === 0 && (request.queryHint ?? request.ocrText)) {
      const shop = new URL("https://serpapi.com/search.json");
      shop.searchParams.set("engine", "google_shopping");
      shop.searchParams.set("q", request.queryHint ?? request.ocrText ?? "");
      shop.searchParams.set("gl", marketGl(request.market));
      shop.searchParams.set("api_key", apiKey);
      const shopPayload = asRecord(await fetchJson(this.id, this.deps.fetch, shop.toString(), { headers: { accept: "application/json" } }));
      const shopRaw = flattenMatches(shopPayload, "shopping_results");
      matches = shopRaw
        .map((m) => matchFromRecord(m, { titleKeys: ["title"], urlKeys: ["link", "product_link", "url"], priceKeys: ["extracted_price", "price"] }))
        .filter((m) => m !== null);
    }
    return { providerId: this.id, live: true, matches, ocrText: request.ocrText ?? null, resolvedQuery: request.queryHint ?? request.ocrText ?? null };
  }
}
