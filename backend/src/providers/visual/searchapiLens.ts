import { asRecord, ensureLive, envGet, fetchJson, keyOrThrow, marketGl, marketCurrency } from "../helpers";
import { ProviderError, type ProviderDeps, type VisualSearchProvider, type VisualSearchRequest, type VisualSearchResult } from "../types";
import { flattenMatches, imageUrlFor, matchFromRecord } from "./visualShared";

export class SearchApiLensProvider implements VisualSearchProvider {
  readonly id = "searchapi_lens";
  readonly stage = "visual_search" as const;
  readonly displayName = "SearchApi.io Google Lens";
  readonly costMicrosPerCall = 2000;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = envGet(deps.env, "SEARCHAPI_KEY", "SEARCHAPI_IO_API_KEY") !== undefined;
  }

  async search(request: VisualSearchRequest): Promise<VisualSearchResult> {
    ensureLive(this.live, this.id);
    const apiKey = keyOrThrow(this.deps.env, this.id, "SEARCHAPI_KEY", "SEARCHAPI_IO_API_KEY");
    const url = new URL("https://www.searchapi.io/api/v1/search");
    url.searchParams.set("engine", "google_lens");
    url.searchParams.set("search_type", "visual_matches");
    url.searchParams.set("gl", marketGl(request.market));
    const imageUrl = imageUrlFor(request);
    if (imageUrl !== null) url.searchParams.set("url", imageUrl);
    if (request.ocrText) url.searchParams.set("q", request.ocrText);
    else if (request.queryHint) url.searchParams.set("q", request.queryHint);
    if (request.crop) {
      url.searchParams.set("crop", `${request.crop.x},${request.crop.y},${request.crop.width},${request.crop.height}`);
    }
    url.searchParams.set("api_key", apiKey);
    const payload = asRecord(await fetchJson(this.id, this.deps.fetch, url.toString(), { headers: { accept: "application/json" } }));
    const rawMatches = flattenMatches(payload, "visual_matches", "matches");
    const matches = rawMatches
      .map((m) =>
        matchFromRecord(m, {
          titleKeys: ["title", "name"],
          urlKeys: ["link", "product_link", "url", "source_url"],
          priceKeys: ["extracted_price", "price"],
        }),
      )
      .filter((m) => m !== null)
      .map((m) => (m !== null && m.currency === null ? { ...m, currency: marketCurrency(request.market) } : m))
      .filter((m) => m !== null);
    // Unwrap /goto tokens via the zero-credit google_resolve engine when present.
    const resolved: Array<(typeof matches)[number]> = [];
    for (let i = 0; i < matches.length; i += 1) {
      const match = matches[i];
      if (!match) continue;
      let canonical = match.canonicalCheckoutUrl;
      const raw = rawMatches[i];
      const token = raw !== undefined && typeof raw === "object" && raw !== null ? asRecord(raw)["link_token"] : undefined;
      if (typeof token === "string" && token.length > 0) {
        const unwrapped = await this.unwrap(token, apiKey).catch(() => null);
        if (unwrapped !== null) canonical = unwrapped;
      }
      if (canonical !== null && (canonical.includes("google.com") || canonical.includes("searchapi.io"))) continue;
      resolved.push({ ...match, canonicalCheckoutUrl: canonical });
    }
    if (request.imageUrl === undefined && request.imageBase64 === undefined) {
      throw new ProviderError(this.id, "missing_image", "searchapi_lens needs an image URL or base64 image");
    }
    return { providerId: this.id, live: true, matches: resolved, ocrText: request.ocrText ?? null, resolvedQuery: request.ocrText ?? request.queryHint ?? null };
  }

  private async unwrap(linkToken: string, apiKey: string): Promise<string | null> {
    const u = new URL("https://www.searchapi.io/api/v1/search");
    u.searchParams.set("engine", "google_resolve");
    u.searchParams.set("link_token", linkToken);
    u.searchParams.set("api_key", apiKey);
    const payload = asRecord(await fetchJson(this.id, this.deps.fetch, u.toString(), { headers: { accept: "application/json" } }));
    const link = payload["link"];
    return typeof link === "string" && link.startsWith("https://") ? link : null;
  }
}
