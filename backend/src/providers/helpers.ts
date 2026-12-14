import { z } from "zod";
import type { Market, RawVendorOffer, SellerTier } from "../types/contracts";
import type { EnvBag } from "../types/ports";
import { ProviderError } from "./types";

export function envGet(env: EnvBag, ...names: readonly string[]): string | undefined {
  for (const name of names) {
    const v = env[name];
    if (v !== undefined && v.trim().length > 0) return v.trim();
  }
  return undefined;
}

export function isLiveKey(env: EnvBag, ...names: readonly string[]): boolean {
  return envGet(env, ...names) !== undefined;
}

export function keyOrThrow(env: EnvBag, providerId: string, ...names: readonly string[]): string {
  const v = envGet(env, ...names);
  if (v === undefined) {
    throw new ProviderError(providerId, "provider_not_live", `${providerId} has no configured key (${names.join("/")})`);
  }
  return v;
}

export function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Readonly<Record<string, unknown>>;
  }
  return {};
}

export function strField(rec: Readonly<Record<string, unknown>>, ...keys: readonly string[]): string | null {
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "string" && v.trim().length > 0) return v;
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

export function numField(rec: Readonly<Record<string, unknown>>, ...keys: readonly string[]): number | null {
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim().length > 0) {
      const n = Number(v.replace(/,/g, ""));
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

export function boolField(rec: Readonly<Record<string, unknown>>, ...keys: readonly string[]): boolean | null {
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "boolean") return v;
    if (v === "true") return true;
    if (v === "false") return false;
  }
  return null;
}

export function arrField(rec: Readonly<Record<string, unknown>>, ...keys: readonly string[]): readonly unknown[] {
  for (const k of keys) {
    const v = rec[k];
    if (Array.isArray(v)) return v;
  }
  return [];
}

/** Parse a decimal string to bigint scaled by 10^digits, string arithmetic only. */
export function parseDecimalScaled(raw: string, digits: number): bigint {
  let s = raw.trim().replace(/[$£€,\s]/g, "");
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith("-")) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  // Expand exponent notation by shifting the decimal point textually.
  const expMatch = /^(\d*)(?:\.(\d*))?[eE]([+-]?\d+)$/.exec(s);
  if (expMatch !== null) {
    const intPart = expMatch[1] ?? "";
    const fracPart = expMatch[2] ?? "";
    const exp = Number.parseInt(expMatch[3] ?? "0", 10);
    const all = intPart + fracPart;
    const point = intPart.length + exp;
    if (point <= 0) s = `0.${"0".repeat(-point)}${all}`;
    else if (point >= all.length) s = `${all}${"0".repeat(point - all.length)}`;
    else s = `${all.slice(0, point)}.${all.slice(point)}`;
  }
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (m === null || ((m[1] ?? "") === "" && (m[2] ?? "") === "")) {
    throw new ProviderError("decimal_parse", "invalid_decimal", `Cannot parse decimal: ${raw}`);
  }
  const intDigits = m[1] ?? "";
  const fracDigits = m[2] ?? "";
  const kept = fracDigits.slice(0, digits).padEnd(digits, "0");
  const dropped = fracDigits.slice(digits);
  let scaled = BigInt(intDigits === "" ? "0" : intDigits) * 10n ** BigInt(digits) + BigInt(kept === "" ? "0" : kept);
  if (dropped.length > 0 && dropped.charCodeAt(0) >= 53) scaled += 1n; // first dropped digit >= '5'
  return negative ? -scaled : scaled;
}

/** Decimal major-unit value (string or number) to integer minor units, string arithmetic. */
export function decimalToMinor(value: string | number): number {
  const text = typeof value === "number" ? String(value) : value;
  const minor = parseDecimalScaled(text, 2);
  const n = Number(minor);
  if (!Number.isSafeInteger(n)) throw new ProviderError("decimal_parse", "amount_out_of_range", `Amount out of range: ${text}`);
  return n;
}

/** Decimal rate (e.g. 0.66 or 1.27) to parts-per-million, string arithmetic. */
export function decimalToPpm(value: string | number): number {
  const text = typeof value === "number" ? String(value) : value;
  return Number(parseDecimalScaled(text, 6));
}

/** (a / b) expressed in ppm, integer arithmetic at 12-digit intermediate scale. */
export function ratioToPpm(numerator: string | number, denominator: string | number): number {
  const num = parseDecimalScaled(typeof numerator === "number" ? String(numerator) : numerator, 12);
  const den = parseDecimalScaled(typeof denominator === "number" ? String(denominator) : denominator, 12);
  if (den <= 0n) throw new ProviderError("decimal_parse", "invalid_decimal", "Ratio denominator must be positive");
  const ppm = (num * 1_000_000n + den / 2n) / den;
  return Number(ppm);
}

/** 1 / rate expressed in ppm, e.g. OER quotes foreign per USD. */
export function reciprocalToPpm(rate: string | number): number {
  return ratioToPpm(1, rate);
}

export function marketCurrency(market: Market): string {
  return market === "AU" ? "AUD" : market === "GB" ? "GBP" : "USD";
}

export function marketGl(market: Market): string {
  return market === "AU" ? "au" : market === "GB" ? "gb" : "us";
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "unknown";
  }
}

export interface OfferParts {
  readonly providerId: string;
  readonly vendorName: string;
  readonly canonicalCheckoutUrl: string;
  readonly affiliateOutboundUrl?: string | null;
  readonly title: string;
  readonly brand?: string | null;
  readonly gtin?: string | null;
  readonly mpn?: string | null;
  readonly currency: string;
  readonly priceStandardMinor: number;
  readonly priceDiscountedMinor?: number | null;
  readonly priceCouponVerifiedMinor?: number | null;
  readonly priceClubMinor?: number | null;
  readonly shippingMinor?: number;
  readonly insuranceMinor?: number;
  readonly originCountry?: string;
  readonly sellerTier?: SellerTier;
  readonly inStock?: boolean;
  readonly productImageUrl?: string | null;
  readonly taxIncludedInSticker?: boolean | null;
  readonly declaredCondition?: RawVendorOffer["declaredCondition"];
  readonly shippingMode?: RawVendorOffer["shippingMode"];
  readonly estimatedDelivery?: string;
  readonly ftaOriginClaimed?: boolean;
}

export function buildOffer(parts: OfferParts, market: Market, index: number): RawVendorOffer {
  const vendorDomain = domainOf(parts.canonicalCheckoutUrl);
  return {
    offerId: `${parts.providerId}:${index}:${vendorDomain}`,
    providerId: parts.providerId,
    vendorName: parts.vendorName,
    vendorDomain,
    sellerTier: parts.sellerTier ?? "authorized_domestic",
    originCountry: parts.originCountry ?? market,
    title: parts.title,
    brand: parts.brand ?? null,
    gtin: parts.gtin ?? null,
    mpn: parts.mpn ?? null,
    currency: parts.currency,
    priceStandardMinor: parts.priceStandardMinor,
    priceDiscountedMinor: parts.priceDiscountedMinor ?? null,
    priceCouponVerifiedMinor: parts.priceCouponVerifiedMinor ?? null,
    priceClubMinor: parts.priceClubMinor ?? null,
    shippingMinor: parts.shippingMinor ?? 0,
    insuranceMinor: parts.insuranceMinor ?? 0,
    shippingMode: parts.shippingMode ?? "domestic",
    taxIncludedInSticker: parts.taxIncludedInSticker ?? (market === "US" ? false : true),
    ftaOriginClaimed: parts.ftaOriginClaimed ?? false,
    customDutyRatePpm: null,
    taxCategory: "standard",
    declaredCondition: parts.declaredCondition ?? null,
    inStock: parts.inStock ?? true,
    estimatedDelivery: parts.estimatedDelivery ?? "",
    productImageUrl: parts.productImageUrl ?? null,
    canonicalCheckoutUrl: parts.canonicalCheckoutUrl,
    affiliateOutboundUrl: parts.affiliateOutboundUrl ?? null,
  };
}

/** Deterministic FNV-1a hash for offline stand-ins. */
export function fnv1a(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 1_000_000;
}

export async function fetchJson(
  providerId: string,
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>,
  url: string,
  init?: RequestInit,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(url, init);
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    throw new ProviderError(providerId, "fetch_failed", `${providerId} request failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    throw new ProviderError(providerId, `http_${res.status}`, `${providerId} HTTP ${res.status}`, res.status);
  }
  try {
    return (await res.json()) as unknown;
  } catch {
    throw new ProviderError(providerId, "invalid_json", `${providerId} returned a non-JSON body`, res.status);
  }
}

export async function fetchText(
  providerId: string,
  fetchFn: (input: string, init?: RequestInit) => Promise<Response>,
  url: string,
  init?: RequestInit,
): Promise<string> {
  let res: Response;
  try {
    res = await fetchFn(url, init);
  } catch (err) {
    throw new ProviderError(providerId, "fetch_failed", `${providerId} request failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw new ProviderError(providerId, `http_${res.status}`, `${providerId} HTTP ${res.status}`, res.status);
  return res.text();
}

export function parseWith<T>(providerId: string, schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ProviderError(providerId, "parse_error", `${providerId} response did not match its schema`);
  }
  return result.data;
}

export function ensureLive(live: boolean, providerId: string): void {
  if (!live) throw new ProviderError(providerId, "provider_not_live", `${providerId} is not live (missing key)`);
}

export function jsonHeaders(extra?: Readonly<Record<string, string>>): Record<string, string> {
  return { accept: "application/json", "content-type": "application/json", ...(extra ?? {}) };
}
