import type { DisambiguationCandidate, GoodsClassification, Market, OcrBlock } from "../types/contracts";
import { normalizeGtin, normalizeMpn } from "../pricing/gtinAndMpnNormalizer";
import { fnv1a } from "../providers/helpers";
import type { ProviderRegistry } from "../providers/registry";
import { extractStructuredProducts, extractVisibleText } from "./scrapeUtils";

export interface ResolvedSku {
  readonly title: string;
  readonly brand: string | null;
  readonly gtin14: string | null;
  readonly baseMpn: string | null;
  readonly classification: GoodsClassification;
  readonly productImageURL: string | null;
  readonly canonicalCheckoutUrl: string | null;
  readonly sourcePriceMinor: number | null;
  readonly candidates: DisambiguationCandidate[];
  readonly tier: 1 | 2 | 3 | 4;
}

export interface ResolveInput {
  readonly sourceURL?: string;
  readonly imageBase64?: string;
  readonly ocrText: string;
  readonly ocrBlocks?: readonly OcrBlock[];
  readonly gtins: readonly string[];
  readonly hint?: string;
  readonly market: Market;
  readonly fetchPage?: (url: string) => Promise<string | null>;
}

const DIGITAL_MARKERS = ["ebook", "e-book", "in-app purchase", "digital download", "app store credit", "gift card code"];

export function classifyGoods(text: string): GoodsClassification {
  const lower = text.toLowerCase();
  return DIGITAL_MARKERS.some((marker) => lower.includes(marker)) ? "digital_in_app_content" : "physical_or_out_of_app_service";
}

function titleFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const last = parsed.pathname.split("/").filter((part) => part.length > 0).pop() ?? parsed.hostname;
    return decodeURIComponent(last).replace(/[-_]+/g, " ").replace(/\.\w+$/, "").trim() || parsed.hostname;
  } catch {
    return "Product";
  }
}

function candidate(index: number, title: string, classification: GoodsClassification, box?: OcrBlock): DisambiguationCandidate {
  return {
    id: `cand-${index + 1}`,
    index,
    title,
    fromPriceDisplay: null,
    x: box?.x ?? 0.08,
    y: box?.y ?? 0.12 + index * 0.22,
    width: box?.width ?? 0.4,
    height: box?.height ?? 0.22,
    goodsClassification: classification,
  };
}

export async function resolveSku(registry: ProviderRegistry, input: ResolveInput): Promise<ResolvedSku> {
  let title = input.hint?.trim() || input.ocrText.trim().split("\n").find((line) => line.trim().length > 2)?.trim() || "";
  let brand: string | null = null;
  let gtin14: string | null = null;
  let baseMpn: string | null = null;
  let productImageURL: string | null = null;
  let canonicalCheckoutUrl: string | null = null;
  let sourcePriceMinor: number | null = null;
  let tier: 1 | 2 | 3 | 4 = 4;

  if (input.sourceURL && input.fetchPage) {
    const html = await input.fetchPage(input.sourceURL);
    if (html) {
      const products = extractStructuredProducts(html, input.sourceURL);
      const first = products[0];
      if (first) {
        title = first.title || title;
        brand = first.brand;
        if (first.gtin) gtin14 = normalizeGtin(first.gtin)?.gtin14 ?? null;
        if (first.mpn) baseMpn = normalizeMpn(first.mpn)?.baseModel ?? null;
        productImageURL = first.productImageUrl;
        canonicalCheckoutUrl = input.sourceURL;
        sourcePriceMinor = first.priceMinor;
        tier = 1;
      } else {
        const visible = extractVisibleText(html).trim();
        if (visible.length > 0 && title.length === 0) title = visible.slice(0, 80);
      }
    }
    if (title.length === 0) title = titleFromUrl(input.sourceURL);
    canonicalCheckoutUrl = canonicalCheckoutUrl ?? input.sourceURL;
    if (tier === 4) tier = 1;
  }

  for (const raw of input.gtins) {
    const normalized = normalizeGtin(raw);
    if (normalized?.gtin14) {
      gtin14 = normalized.gtin14;
      if (tier > 2) tier = 2;
      break;
    }
  }

  if (input.imageBase64 && (title.length === 0 || tier === 4)) {
    const vision = await registry.classifyWithFailover({
      imageBase64: input.imageBase64,
      ocrText: input.ocrText,
      market: input.market,
      promptHint: input.hint,
    });
    if (vision.title) title = vision.title;
    brand = vision.brand ?? brand;
    if (vision.gtin) gtin14 = normalizeGtin(vision.gtin)?.gtin14 ?? gtin14;
    if (vision.mpn) baseMpn = normalizeMpn(vision.mpn)?.baseModel ?? null;
    tier = vision.live ? 4 : 3;
    if (!vision.live) {
      const visual = await registry.searchWithFailover({
        imageBase64: input.imageBase64,
        ocrText: input.ocrText,
        queryHint: title || input.ocrText,
        market: input.market,
      });
      const match = visual.matches[0];
      if (match) {
        title = match.title || title;
        if (match.gtin) gtin14 = normalizeGtin(match.gtin)?.gtin14 ?? gtin14;
        if (match.mpn) baseMpn = normalizeMpn(match.mpn)?.baseModel ?? null;
        canonicalCheckoutUrl = match.canonicalCheckoutUrl ?? canonicalCheckoutUrl;
        productImageURL = match.productImageUrl ?? productImageURL;
        tier = 3;
      }
    }
  }

  if (title.length === 0) {
    title = input.sourceURL ? titleFromUrl(input.sourceURL) : `Captured item ${fnv1a(input.ocrText || "item").toString(36)}`;
  }

  const lines = input.ocrText
    .split(/\n|\|/)
    .map((line) => line.trim())
    .filter((line) => line.length > 2);
  const candidates: DisambiguationCandidate[] = [];
  const blocks = input.ocrBlocks ?? [];
  if (input.gtins.length > 1) {
    const headline = (title.split("\n")[0] ?? title).trim().slice(0, 48) || "Item";
    input.gtins.forEach((gtin, index) => {
      const normalized = normalizeGtin(gtin)?.gtin14 ?? gtin.trim();
      const digits = normalized.replace(/\D/g, "");
      const block = digits.length >= 8
        ? blocks.find((item) => item.text.replace(/\D/g, "").includes(digits))
        : undefined;
      const label = `${headline} · ${normalized}`.slice(0, 80);
      candidates.push(candidate(index, label, classifyGoods(headline), block));
    });
  } else if (input.imageBase64 && lines.length >= 2 && /\b(and|multi|choose)\b/i.test(input.ocrText)) {
    lines.slice(0, 4).forEach((line, index) => {
      const block = blocks.find((item) => {
        const text = item.text.trim();
        return text === line || text.startsWith(line) || line.startsWith(text);
      });
      candidates.push(candidate(index, line, classifyGoods(line), block));
    });
  }

  return {
    title: title.slice(0, 140),
    brand,
    gtin14,
    baseMpn,
    classification: classifyGoods(`${title} ${input.ocrText}`),
    productImageURL,
    canonicalCheckoutUrl,
    sourcePriceMinor,
    candidates,
    tier,
  };
}
