import { asRecord, ensureLive, envGet, fetchJson, keyOrThrow, marketCurrency } from "../helpers";
import type { ProviderDeps, VisualSearchProvider, VisualSearchRequest, VisualSearchResult } from "../types";
import { flattenMatches, imageUrlFor, matchFromRecord } from "./visualShared";

export class Channel3LicensedProvider implements VisualSearchProvider {
  readonly id = "channel3_licensed";
  readonly stage = "visual_search" as const;
  readonly displayName = "Channel3 licensed image search";
  readonly costMicrosPerCall = 3000;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live = envGet(deps.env, "CHANNEL3_API_KEY") !== undefined;
  }

  async search(request: VisualSearchRequest): Promise<VisualSearchResult> {
    ensureLive(this.live, this.id);
    const apiKey = keyOrThrow(this.deps.env, this.id, "CHANNEL3_API_KEY");
    const imageUrl = imageUrlFor(request);
    const body: Record<string, unknown> = { market: request.market.toLowerCase(), currency: marketCurrency(request.market) };
    if (request.imageUrl) body["image_url"] = request.imageUrl;
    else if (request.imageBase64) body["image_base64"] = request.imageBase64;
    else if (imageUrl) body["image_url"] = imageUrl;
    if (request.queryHint) body["query"] = request.queryHint;
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, "https://api.channel3.com/v1/image-search", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    const raw = flattenMatches(payload, "products", "results", "matches");
    const matches = raw
      .map((m) => matchFromRecord(m, { titleKeys: ["title", "name"], urlKeys: ["url", "product_url", "link"], priceKeys: ["extracted_price", "price"] }))
      .filter((m) => m !== null);
    return { providerId: this.id, live: true, matches, ocrText: request.ocrText ?? null, resolvedQuery: request.queryHint ?? null };
  }
}
