import { asRecord, arrField, ensureLive, envGet, fetchJson, strField } from "../helpers";
import type { ProviderDeps, VisualSearchProvider, VisualSearchRequest, VisualSearchResult } from "../types";

export class EbayBrowseImageProvider implements VisualSearchProvider {
  readonly id = "ebay_browse_image";
  readonly stage = "visual_search" as const;
  readonly displayName = "eBay Browse image search";
  readonly costMicrosPerCall = 0;
  readonly live: boolean;
  private readonly deps: ProviderDeps;

  constructor(deps: ProviderDeps) {
    this.deps = deps;
    this.live =
      envGet(deps.env, "EBAY_CLIENT_ID") !== undefined && envGet(deps.env, "EBAY_CLIENT_SECRET") !== undefined;
  }

  private async accessToken(): Promise<string> {
    const clientId = envGet(this.deps.env, "EBAY_CLIENT_ID") ?? "";
    const clientSecret = envGet(this.deps.env, "EBAY_CLIENT_SECRET") ?? "";
    const basic = btoa(`${clientId}:${clientSecret}`);
    const payload = asRecord(
      await fetchJson(this.id, this.deps.fetch, "https://api.ebay.com/identity/v1/oauth2/token", {
        method: "POST",
        headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope/buy.browse" }).toString(),
      }),
    );
    const token = payload["access_token"];
    if (typeof token !== "string") throw new Error("eBay OAuth response had no access_token");
    return token;
  }

  async search(request: VisualSearchRequest): Promise<VisualSearchResult> {
    ensureLive(this.live, this.id);
    const token = await this.accessToken();
    const marketplace = request.market === "GB" ? "EBAY_GB" : request.market === "AU" ? "EBAY_AU" : "EBAY_US";
    const headers = { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json" };
    let payload: Readonly<Record<string, unknown>>;
    if (request.imageBase64 || request.imageUrl) {
      payload = asRecord(
        await fetchJson(this.id, this.deps.fetch, "https://api.ebay.com/buy/browse/v1/item_summary/search_by_image", {
          method: "POST",
          headers: { ...headers, "x-ebay-c-marketplace-id": marketplace },
          body: JSON.stringify({
            ...(request.imageBase64 ? { image: request.imageBase64, imageType: "BASE_64" } : { imageUrl: request.imageUrl }),
            limit: 10,
          }),
        }),
      );
    } else {
      const q = request.queryHint ?? request.ocrText ?? "";
      const url = new URL("https://api.ebay.com/buy/browse/v1/item_summary/search");
      url.searchParams.set("q", q);
      url.searchParams.set("limit", "10");
      payload = asRecord(await fetchJson(this.id, this.deps.fetch, url.toString(), { headers: { ...headers, "x-ebay-c-marketplace-id": marketplace } }));
    }
    const items = arrField(payload, "itemSummaries");
    const matches: VisualSearchResult["matches"] = items.flatMap((raw) => {
      const rec = asRecord(raw);
      const title = strField(rec, "title");
      const url = strField(rec, "itemWebUrl");
      if (title === null || url === null) return [];
      const price = asRecord(rec["price"]);
      const priceValue = price["value"];
      let priceMinor: number | null = null;
      if (typeof priceValue === "string" || typeof priceValue === "number") {
        try {
          const { decimalToMinor } = { decimalToMinor: (v: string) => Number(BigInt(Math.round(Number(v) * 100))) };
          void decimalToMinor;
          priceMinor = Math.round(Number(priceValue) * 100);
        } catch {
          priceMinor = null;
        }
      }
      const image = asRecord(rec["image"]);
      return [
        {
          title,
          canonicalCheckoutUrl: url,
          productImageUrl: strField(image, "imageUrl", "url") ?? strField(rec, "thumbnailImages"),
          priceMinor,
          currency: strField(price, "currency"),
          sellerName: strField(asRecord(rec["seller"]), "username"),
          gtin: strField(rec, "gtin"),
          mpn: null,
        },
      ];
    });
    return { providerId: this.id, live: true, matches, ocrText: request.ocrText ?? null, resolvedQuery: request.queryHint ?? request.ocrText ?? null };
  }
}
