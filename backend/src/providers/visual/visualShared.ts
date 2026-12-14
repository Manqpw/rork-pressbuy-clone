import { asRecord, arrField, decimalToMinor, numField, strField } from "../helpers";
import type { VisualMatch } from "../types";

export function matchFromRecord(
  raw: unknown,
  opts: { readonly titleKeys: readonly string[]; readonly urlKeys: readonly string[]; readonly priceKeys: readonly string[] },
): VisualMatch | null {
  const rec = asRecord(raw);
  const title = strField(rec, ...opts.titleKeys);
  const url = strField(rec, ...opts.urlKeys);
  if (title === null || url === null || !url.startsWith("http")) return null;
  const priceRaw = numField(rec, ...opts.priceKeys);
  return {
    title,
    canonicalCheckoutUrl: url,
    productImageUrl: strField(rec, "image", "thumbnail", "image_url", "img", "product_image"),
    priceMinor: priceRaw !== null ? safeMinor(priceRaw, rec) : null,
    currency: strField(rec, "currency", "price_currency"),
    sellerName: strField(rec, "seller", "source", "merchant", "store_name"),
    gtin: strField(rec, "gtin", "gtin14", "ean"),
    mpn: strField(rec, "mpn", "sku"),
  };
}

function safeMinor(value: number, rec: Readonly<Record<string, unknown>>): number | null {
  // Extracted price fields are major units; *_minor fields are already minor.
  const keys = Object.keys(rec);
  void keys;
  try {
    // Values >= 10000 with no decimal point are ambiguous; treat provider "extracted_price" style as major.
    return decimalToMinor(String(value));
  } catch {
    return null;
  }
}

export function flattenMatches(root: Readonly<Record<string, unknown>>, ...keys: readonly string[]): readonly unknown[] {
  const direct = arrField(root, ...keys);
  if (direct.length > 0) return direct;
  const data = asRecord(root["data"]);
  return arrField(data, ...keys);
}

export function imageUrlFor(request: { readonly imageUrl?: string; readonly imageBase64?: string }): string | null {
  if (request.imageUrl) return request.imageUrl;
  if (request.imageBase64) return `data:image/jpeg;base64,${request.imageBase64}`;
  return null;
}
