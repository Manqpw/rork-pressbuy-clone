import { asRecord, ensureLive, envGet, fetchJson, fetchText, marketGl } from "../helpers";
import type { ProviderDeps, VisualSearchProvider, VisualSearchRequest, VisualSearchResult } from "../types";
import { flattenMatches, imageUrlFor, matchFromRecord } from "./visualShared";

export class BrightDataLensProvider implements VisualSearchProvider {
  readonly id = "brightdata_lens";
  readonly stage = "visual_search" as const;
  readonly displayName = "Bright Data Lens (SERP request)";
  readonly costMicrosPerCall = 1500;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = envGet(deps.env, "BRIGHT_DATA_API_KEY", "BRIGHTDATA_API_KEY") !== undefined;
  }

  async search(request: VisualSearchRequest): Promise<VisualSearchResult> {
    ensureLive(this.live, this.id);
    const apiKey = envGet(this.deps.env, "BRIGHT_DATA_API_KEY", "BRIGHTDATA_API_KEY");
    if (apiKey === undefined) return { providerId: this.id, live: false, matches: [], ocrText: null, resolvedQuery: null };
    const zone = envGet(this.deps.env, "BRIGHT_DATA_ZONE") ?? "serp";
    const imageUrl = imageUrlFor(request);
    const lensParams = new URLSearchParams();
    lensParams.set("gl", marketGl(request.market));
    if (imageUrl !== null) lensParams.set("url", imageUrl);
    if (request.ocrText) lensParams.set("q", request.ocrText);
    const lensUrl = `https://www.google.com/searchbyimage?${lensParams.toString()}`;
    const apiUrl = new URL("https://api.brightdata.com/request");
    apiUrl.searchParams.set("url", lensUrl);
    apiUrl.searchParams.set("zone", zone);
    apiUrl.searchParams.set("format", "json");
    const headers = { authorization: `Bearer ${apiKey}`, accept: "application/json" };
    let matches: VisualSearchResult["matches"] = [];
    try {
      const payload = asRecord(await fetchJson(this.id, this.deps.fetch, apiUrl.toString(), { headers }));
      const raw = flattenMatches(payload, "visual_matches", "organic", "results");
      matches = raw
        .map((m) => matchFromRecord(m, { titleKeys: ["title", "name"], urlKeys: ["link", "url", "product_link"], priceKeys: ["extracted_price", "price"] }))
        .filter((m) => m !== null);
    } catch {
      const text = await fetchText(this.id, this.deps.fetch, apiUrl.toString(), { headers });
      const urls = [...text.matchAll(/https?:\/\/[^\s"'<>]+/g)].map((m) => m[0]).filter((u) => !u.includes("google.com"));
      matches = urls.slice(0, 5).map((url) => ({
        title: `Bright Data result`,
        canonicalCheckoutUrl: url,
        productImageUrl: null,
        priceMinor: null,
        currency: null,
        sellerName: null,
        gtin: null,
        mpn: null,
      }));
    }
    return { providerId: this.id, live: true, matches, ocrText: request.ocrText ?? null, resolvedQuery: request.queryHint ?? request.ocrText ?? null };
  }
}
