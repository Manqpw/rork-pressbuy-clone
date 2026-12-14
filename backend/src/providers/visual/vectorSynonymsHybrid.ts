import { asRecord, arrField, ensureLive, envGet, fetchJson, strField } from "../helpers";
import { ProviderError, type ProviderDeps, type VisualSearchProvider, type VisualSearchRequest, type VisualSearchResult } from "../types";
import { imageUrlFor } from "./visualShared";

/**
 * Vector-synonym hybrid cache lookup. Uses Turbopuffer when TURBOPUFFER_API_KEY is set,
 * otherwise Qdrant. Requires a caller-supplied embedding; without one it errors so the
 * registry falls through to the next visual-search provider rather than guessing.
 */
export class VectorSynonymsHybridProvider implements VisualSearchProvider {
  readonly id = "vector_synonyms_hybrid";
  readonly stage = "visual_search" as const;
  readonly displayName = "Vector synonyms hybrid (Qdrant / Turbopuffer)";
  readonly costMicrosPerCall = 50;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live =
      envGet(deps.env, "TURBOPUFFER_API_KEY") !== undefined ||
      envGet(deps.env, "QDRANT_URL") !== undefined;
  }

  async search(request: VisualSearchRequest): Promise<VisualSearchResult> {
    ensureLive(this.live, this.id);
    if (request.embedding === undefined || request.embedding.length === 0) {
      throw new ProviderError(this.id, "missing_embedding", "vector_synonyms_hybrid needs a precomputed embedding vector");
    }
    const turboKey = envGet(this.deps.env, "TURBOPUFFER_API_KEY");
    if (turboKey !== undefined) return this.searchTurbopuffer(turboKey, request);
    return this.searchQdrant(request);
  }

  private async searchQdrant(request: VisualSearchRequest): Promise<VisualSearchResult> {
    const base = envGet(this.deps.env, "QDRANT_URL");
    if (base === undefined) throw new ProviderError(this.id, "provider_not_live", "QDRANT_URL is not set");
    const apiKey = envGet(this.deps.env, "QDRANT_API_KEY");
    const url = `${base.replace(/\/+$/, "")}/collections/pressbuy_products/points/query`;
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, url, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          ...(apiKey !== undefined ? { "api-key": apiKey } : {}),
        },
        body: JSON.stringify({ query: [...(request.embedding ?? [])], limit: 10, with_payload: true }),
      }),
    );
    const result = asRecord(payload["result"]);
    const points = arrField(result, "points");
    return { providerId: this.id, live: true, matches: points.flatMap((p) => this.matchFromPayload(asRecord(p)["payload"])), ocrText: request.ocrText ?? null, resolvedQuery: strField(asRecord(points[0]), "id") };
  }

  private async searchTurbopuffer(apiKey: string, request: VisualSearchRequest): Promise<VisualSearchResult> {
    const url = "https://api.turbopuffer.com/namespaces/pressbuy_products/_search";
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, url, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ distance: "cosine", vector: [...(request.embedding ?? [])], top_k: 10, include_attributes: true }),
      }),
    );
    const rows = arrField(payload, "rows", "results");
    return { providerId: this.id, live: true, matches: rows.flatMap((r) => this.matchFromPayload(asRecord(r)["attributes"] ?? r)), ocrText: request.ocrText ?? null, resolvedQuery: request.queryHint ?? null };
  }

  private matchFromPayload(raw: unknown): VisualSearchResult["matches"] {
    const rec = asRecord(raw);
    const title = strField(rec, "title", "name");
    const url = strField(rec, "canonical_url", "canonicalCheckoutUrl", "url");
    if (title === null || url === null || !url.startsWith("http")) return [];
    const price = rec["price_minor"];
    return [
      {
        title,
        canonicalCheckoutUrl: url,
        productImageUrl: strField(rec, "image_url", "product_image"),
        priceMinor: typeof price === "number" && Number.isSafeInteger(price) ? price : null,
        currency: strField(rec, "currency"),
        sellerName: strField(rec, "seller_name", "vendor"),
        gtin: strField(rec, "gtin"),
        mpn: strField(rec, "mpn"),
      },
    ];
  }
}

export function imageForVector(request: VisualSearchRequest): string | null {
  return imageUrlFor(request);
}
