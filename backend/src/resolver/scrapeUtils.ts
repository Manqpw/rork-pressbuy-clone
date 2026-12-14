import { parse as parseHtml } from "node-html-parser";
import { decimalToMinor } from "../providers/helpers";
import type { FetchLike } from "../types/ports";

/**
 * SSRF guard, prompt-injection sanitiser and structured-product extraction for scraped pages.
 * Network access is injected (FetchLike) so the same code runs on Cloudflare Workers and in tests.
 * DNS resolution is injected optionally; literal-IP and hostname tricks are always checked.
 */

export class SsrfError extends Error {
  readonly code = "ssrf_blocked";
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
  }
}

function parseDottedIpv4(host: string): readonly number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out.push(n);
  }
  return out;
}

/** Expand common IP-literal encodings (single integer, hex, octal, short forms) to dotted IPv4. */
export function expandIpv4Literal(host: string): string | null {
  const h = host.trim().toLowerCase();
  const dotted = parseDottedIpv4(h);
  if (dotted !== null) return dotted.join(".");
  // Single numeric literal: decimal, 0x hex, or 0-prefixed octal.
  let value: number | null = null;
  if (/^0x[0-9a-f]+$/.test(h)) value = parseInt(h, 16);
  else if (/^0[0-7]+$/.test(h) && h.length > 1) value = parseInt(h, 8);
  else if (/^\d+$/.test(h)) value = Number(h);
  if (value !== null && Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff) {
    return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
  }
  // Short dotted forms such as 127.1 or 10.1.2 (last part carries the remaining bytes).
  const parts = h.split(".");
  if (parts.length >= 2 && parts.length <= 3 && parts.every((p) => /^\d+$/.test(p))) {
    const nums = parts.map((p) => Number(p));
    const last = nums[nums.length - 1] ?? 0;
    const head = nums.slice(0, -1);
    if (head.every((n) => n <= 255) && last <= 0xffffff) {
      const bytes = [...head];
      const remaining = 4 - head.length;
      for (let i = remaining - 1; i >= 0; i -= 1) bytes.push(Math.floor(last / 256 ** i) % 256);
      return bytes.join(".");
    }
  }
  return null;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const raw = ip.trim().toLowerCase();
  // Unwrap IPv4-mapped IPv6.
  if (raw.startsWith("::ffff:")) {
    const inner = raw.slice("::ffff:".length);
    const expanded = expandIpv4Literal(inner);
    if (expanded !== null) return isPrivateOrReservedIp(expanded);
    return true;
  }
  // IPv6 checks.
  if (raw.includes(":")) {
    const h = raw.replace(/^\[|\]$/g, "");
    if (h === "::" || h === "::1") return true;
    const first = h.split(":")[0] ?? "";
    if (first.startsWith("fe8") || first.startsWith("fe9") || first.startsWith("fea") || first.startsWith("feb")) return true;
    if (first.startsWith("fc") || first.startsWith("fd")) return true; // unique-local fc00::/7 (fc/fd first byte approx)
    if (first === "ff" || h.startsWith("ff")) return true;
    if (h.startsWith("2001:db8") || h.startsWith("100::") || h.startsWith("64:ff9b:")) return true;
    // Any other IPv6 literal: only allow global unicast 2000::/3.
    const firstValue = parseInt(first === "" ? "0" : first, 16);
    if (Number.isFinite(firstValue)) return !(firstValue >= 0x2000 && firstValue <= 0x3fff);
    return true;
  }
  const expanded = expandIpv4Literal(raw) ?? raw;
  const parts = parseDottedIpv4(expanded);
  if (parts === null) return true; // not a recognisable IPv4 literal: treat as unsafe when used as IP
  const [a = 0, b = 0, c = 0] = parts;
  if (a === 0) return true; // 0.0.0.0/8 unspecified / software
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast + reserved (240/4 and broadcast included)
  return false;
}

const BLOCKED_HOSTNAMES: ReadonlySet<string> = new Set([
  "localhost",
  "localdomain",
  "metadata.google.internal",
  "metadata",
  "instance-data",
]);

/**
 * Synchronous SSRF check on the URL itself: scheme, credentials tricks, localhost names,
 * and every IP-literal encoding (URL parsing already normalises most, this is defence in depth).
 * Returns the parsed URL or throws SsrfError.
 */
export function assertSafePublicUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError(`Unparseable URL: ${rawUrl.slice(0, 120)}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new SsrfError(`Blocked non-http(s) scheme: ${url.protocol}`);
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname.length === 0) throw new SsrfError("Blocked empty hostname");
  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new SsrfError(`Blocked local hostname: ${hostname}`);
  }
  // Userinfo tricks (https://trusted.example@127.0.0.1/) surface via hostname, but reject userinfo outright.
  if (url.username.length > 0 || url.password.length > 0) {
    throw new SsrfError("Blocked URL with embedded credentials");
  }
  const expanded = expandIpv4Literal(hostname);
  const looksNumeric = /^\d+$/.test(hostname) || hostname.split(".").every((p) => /^\d+$/.test(p) || /^0x[0-9a-f]+$/i.test(p));
  if (hostname.includes(":") || (hostname.startsWith("[") && hostname.endsWith("]"))) {
    if (isPrivateOrReservedIp(hostname)) throw new SsrfError(`Blocked private/reserved IP literal: ${hostname}`);
    return url;
  }
  if (expanded !== null && (looksNumeric || /^\d+\.\d+\.\d+\.\d+$/.test(hostname))) {
    if (isPrivateOrReservedIp(expanded)) throw new SsrfError(`Blocked private/reserved IP literal: ${hostname}`);
    return url;
  }
  if (looksNumeric) throw new SsrfError(`Blocked malformed numeric host: ${hostname}`);
  return url;
}

export type DnsLookup = (hostname: string) => Promise<readonly string[]>;

/** Full guard: literal checks plus injected DNS resolution when a lookup function is supplied. */
export async function assertSafePublicUrlWithDns(rawUrl: string, lookup?: DnsLookup): Promise<URL> {
  const url = assertSafePublicUrl(rawUrl);
  if (lookup !== undefined) {
    const hostname = url.hostname.toLowerCase();
    const expanded = expandIpv4Literal(hostname);
    if (expanded === null && !hostname.includes(":")) {
      let addresses: readonly string[];
      try {
        addresses = await lookup(hostname);
      } catch {
        throw new SsrfError(`Unresolvable host: ${hostname}`);
      }
      if (addresses.length === 0) throw new SsrfError(`Unresolvable host: ${hostname}`);
      for (const addr of addresses) {
        if (isPrivateOrReservedIp(addr)) throw new SsrfError(`Blocked host ${hostname} resolves to a private/reserved address`);
      }
    }
  }
  return url;
}

export interface SafeFetchOptions {
  readonly fetch: FetchLike;
  readonly maxRedirects?: number;
  readonly maxBytes?: number;
  readonly lookup?: DnsLookup;
  readonly userAgent?: string;
}

export interface SafeFetchResult {
  readonly finalUrl: string;
  readonly body: string;
  readonly status: number;
}

export async function safeFetchText(rawUrl: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  const maxRedirects = opts.maxRedirects ?? 4;
  const maxBytes = opts.maxBytes ?? 1_500_000;
  let current = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const url = await assertSafePublicUrlWithDns(current, opts.lookup);
    const res = await opts.fetch(url.toString(), {
      redirect: "manual",
      headers: {
        "user-agent": opts.userAgent ?? "PressBuyBot/1.0",
        accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5",
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (loc === null || loc.length === 0) throw new SsrfError("Redirect without Location header");
      current = new URL(loc, url).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url.hostname}`);
    const text = await res.text();
    const body = text.length > maxBytes ? text.slice(0, maxBytes) : text;
    return { finalUrl: url.toString(), body, status: res.status };
  }
  throw new SsrfError("Exceeded maximum safe redirects");
}

// ---------------------------------------------------------------------------
// Prompt-injection sanitiser
// ---------------------------------------------------------------------------

const INVISIBLE_RE = /[\u{E0000}-\u{E007F}\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/gu;

export function stripPromptInjectionText(text: string): string {
  return text.replace(INVISIBLE_RE, "");
}

function isHiddenStyle(style: string): boolean {
  const s = style.toLowerCase().replace(/\s+/g, "");
  if (s.includes("display:none")) return true;
  if (s.includes("visibility:hidden")) return true;
  if (/(^|;)opacity:0([;}./]|$)/.test(s) || s.includes("opacity:0;") || s.includes("opacity:0}")) return true;
  if (s.includes("font-size:0")) return true;
  if (s.includes("height:0") && s.includes("overflow:hidden")) return true;
  if (/left:-\d+px/.test(s) && s.includes("position:absolute")) return true;
  if (/top:-\d+px/.test(s) && s.includes("position:absolute")) return true;
  if (s.includes("text-indent:-9999")) return true;
  if (s.includes("clip:rect(0")) return true;
  return false;
}

/** Remove hidden/non-content DOM and invisible Unicode before any scraped text reaches a model. */
export function sanitizeHtml(rawHtml: string): string {
  const cleaned = stripPromptInjectionText(rawHtml);
  const root = parseHtml(cleaned);
  const removeTags = new Set(["script", "style", "noscript", "iframe", "svg", "template", "form", "input", "button", "nav", "footer", "header"]);
  // JSON-LD scripts are data for extraction, kept only when sanitizeForExtraction is impossible here:
  // the sanitiser is for visible text, so scripts are removed from the returned markup.
  const walk = (node: { tagName?: string; attributes?: Record<string, string>; childNodes: Array<{ tagName?: string; attributes?: Record<string, string>; childNodes: Array<unknown>; remove: () => void }> }): void => {
    for (const child of [...node.childNodes]) {
      const el = child as { tagName?: string; attributes?: Record<string, string>; childNodes: Array<unknown>; remove: () => void };
      const tag = (el.tagName ?? "").toLowerCase();
      if (removeTags.has(tag)) {
        el.remove();
        continue;
      }
      const attrs = el.attributes ?? {};
      const style = attrs["style"] ?? "";
      if (isHiddenStyle(style)) {
        el.remove();
        continue;
      }
      if ("hidden" in attrs) {
        el.remove();
        continue;
      }
      const ariaHidden = (attrs["aria-hidden"] ?? "").toLowerCase();
      if (ariaHidden === "true") {
        el.remove();
        continue;
      }
      walk(el as never);
    }
  };
  // Strip HTML comments by rebuilding without them: node-html-parser keeps them as nodes; remove comment nodes.
  walk(root as never);
  let html = root.toString();
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  return stripPromptInjectionText(html);
}

export function extractVisibleText(rawHtml: string): string {
  const sanitized = sanitizeHtml(rawHtml);
  const root = parseHtml(sanitized);
  const text = root.textContent;
  return stripPromptInjectionText(text).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

// ---------------------------------------------------------------------------
// Structured product extraction: JSON-LD Product + Shopify .js
// ---------------------------------------------------------------------------

export interface ExtractedProduct {
  readonly title: string | null;
  readonly brand: string | null;
  readonly gtin: string | null;
  readonly mpn: string | null;
  readonly currency: string | null;
  readonly priceMinor: number | null;
  readonly compareAtMinor: number | null;
  readonly availability: "in_stock" | "out_of_stock" | "unknown";
  readonly canonicalCheckoutUrl: string | null;
  readonly productImageUrl: string | null;
  readonly source: "json_ld" | "shopify_js";
}

function rec(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Readonly<Record<string, unknown>>) : {};
}

function str(recv: Readonly<Record<string, unknown>>, ...keys: readonly string[]): string | null {
  for (const k of keys) {
    const v = recv[k];
    if (typeof v === "string" && v.trim().length > 0) return v;
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

function tryMinor(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    try {
      return decimalToMinor(String(value));
    } catch {
      return null;
    }
  }
  if (typeof value === "string" && value.trim().length > 0) {
    try {
      return decimalToMinor(value);
    } catch {
      return null;
    }
  }
  return null;
}

function availabilityOf(recv: Readonly<Record<string, unknown>>): ExtractedProduct["availability"] {
  const v = (str(recv, "availability") ?? "").toLowerCase();
  if (v.includes("instock") || v.includes("in_stock")) return "in_stock";
  if (v.includes("outofstock") || v.includes("out_of_stock") || v.includes("soldout")) return "out_of_stock";
  if (recv["available"] === true) return "in_stock";
  if (recv["available"] === false) return "out_of_stock";
  return "unknown";
}

function productFromJsonLdNode(node: Readonly<Record<string, unknown>>): ExtractedProduct | null {
  const type = node["@type"];
  const types = Array.isArray(type) ? type : [type];
  if (!types.some((t) => t === "Product" || t === "ProductGroup")) return null;
  const offersRaw = node["offers"];
  const offerList: readonly unknown[] = Array.isArray(offersRaw) ? offersRaw : offersRaw !== undefined ? [offersRaw] : [];
  const firstOffer = offerList.length > 0 ? rec(offerList[0]) : {};
  const brandRaw = node["brand"];
  const brand = typeof brandRaw === "string" ? brandRaw : str(rec(brandRaw), "@id", "name");
  const imageRaw = node["image"];
  const image = typeof imageRaw === "string" ? imageRaw : Array.isArray(imageRaw) && typeof imageRaw[0] === "string" ? imageRaw[0] : str(rec(Array.isArray(imageRaw) ? imageRaw[0] : imageRaw), "url", "@id");
  return {
    title: str(node, "name", "title"),
    brand,
    gtin: str(node, "gtin", "gtin14", "gtin13", "gtin12", "gtin8", "isbn"),
    mpn: str(node, "mpn", "sku"),
    currency: str(firstOffer, "priceCurrency", "currency"),
    priceMinor: tryMinor(firstOffer["price"] ?? firstOffer["lowPrice"]),
    compareAtMinor: null,
    availability: availabilityOf(firstOffer),
    canonicalCheckoutUrl: str(firstOffer, "url", "availability") !== null && str(firstOffer, "url") !== null ? str(firstOffer, "url") : null,
    productImageUrl: image,
    source: "json_ld",
  };
}

export function parseJsonLdProducts(jsonText: string): readonly ExtractedProduct[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText) as unknown;
  } catch {
    return [];
  }
  const out: ExtractedProduct[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value === "object" && value !== null) {
      const node = value as Readonly<Record<string, unknown>>;
      const p = productFromJsonLdNode(node);
      if (p !== null) out.push(p);
      const graph = node["@graph"];
      if (Array.isArray(graph)) {
        for (const item of graph) visit(item);
      }
      const main = node["mainEntity"];
      if (main !== undefined) visit(main);
    }
  };
  visit(parsed);
  return out;
}

export function extractJsonLdProducts(html: string): readonly ExtractedProduct[] {
  const root = parseHtml(stripPromptInjectionText(html));
  const out: ExtractedProduct[] = [];
  for (const script of root.querySelectorAll("script")) {
    const type = (script.getAttribute("type") ?? "").toLowerCase();
    if (type.includes("ld+json")) {
      out.push(...parseJsonLdProducts(script.textContent));
    }
  }
  return out;
}

/** Parse a Shopify storefront product `.js` payload (object form). */
export function extractShopifyProduct(payload: unknown, pageUrl?: string): readonly ExtractedProduct[] {
  const product = rec(payload);
  if (typeof product["title"] !== "string" && !Array.isArray(product["variants"])) return [];
  const variants: readonly unknown[] = Array.isArray(product["variants"]) ? product["variants"] : [product];
  const currency = str(product, "currency");
  const imageRaw = product["featured_image"];
  const image = typeof imageRaw === "string" ? imageRaw : str(rec(imageRaw), "src", "url");
  const handle = str(product, "handle");
  const out: ExtractedProduct[] = [];
  variants.forEach((raw, i) => {
    const v = rec(raw);
    const priceMinor = typeof v["price"] === "number" ? Math.trunc(v["price"]) : tryMinor(v["price"]);
    // Shopify .js prices are already integer minor units.
    const compareRaw = v["compare_at_price"];
    const compareAtMinor = typeof compareRaw === "number" ? Math.trunc(compareRaw) : tryMinor(compareRaw);
    const idPart = str(v, "id", "sku");
    let url: string | null = pageUrl ?? null;
    if (url === null && handle !== null) url = `https://${handle}`;
    if (url !== null && idPart !== null && variants.length > 1) {
      url = `${url.split("?")[0]}?variant=${encodeURIComponent(idPart)}`;
    }
    out.push({
      title: str(v, "title", "name") ?? str(product, "title", "name"),
      brand: str(product, "vendor", "brand"),
      gtin: str(v, "gtin", "barcode") ?? str(product, "gtin", "barcode"),
      mpn: str(v, "sku") ?? str(product, "mpn"),
      currency,
      priceMinor,
      compareAtMinor,
      availability: availabilityOf(v),
      canonicalCheckoutUrl: url,
      productImageUrl: image,
      source: "shopify_js",
    });
    void i;
  });
  return out;
}

export function extractShopifyJsText(jsText: string, pageUrl?: string): readonly ExtractedProduct[] {
  try {
    return extractShopifyProduct(JSON.parse(jsText) as unknown, pageUrl);
  } catch {
    return [];
  }
}

export function extractStructuredProducts(html: string, pageUrl?: string): readonly ExtractedProduct[] {
  const fromLd = extractJsonLdProducts(html);
  const shopify = extractShopifyProductFromHtml(html, pageUrl);
  return [...fromLd, ...shopify];
}

export function extractShopifyProductFromHtml(html: string, pageUrl?: string): readonly ExtractedProduct[] {
  const root = parseHtml(html);
  for (const script of root.querySelectorAll("script")) {
    const text = script.textContent.trim();
    if (text.startsWith("{") && text.includes("\"variants\"")) {
      const parsed = extractShopifyJsText(text, pageUrl);
      if (parsed.length > 0) return parsed;
    }
  }
  return [];
}
