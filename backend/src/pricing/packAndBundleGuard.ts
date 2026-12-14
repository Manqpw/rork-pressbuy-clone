import type { OfferCondition } from "../types/contracts";

export interface ListingAnalysis {
  readonly packCount: number;
  readonly isBundle: boolean;
  readonly detectedCondition: OfferCondition;
}

const PACK_OF_RE = /\b(?:pack|box|set|case)\s+of\s*(\d+)\b/i;
const COUNT_PACK_RE = /\b(\d+)\s*[-\s]?(?:pack|pk|count|ct|pcs|pieces)\b/i;
const TWIN_PACK_RE = /\btwin\s+pack\b/i;
const SHORTHAND_MULTIPLIER_RE =
  /(?<!\d)(?<!\d\s)(?<!Series\s)(?<!series\s)(?<!Model\s)(?<!Fujifilm\s)(?<!Moto\s)[x×]\s*([2-9]|\d{2,})\b(?!\s*(?:mm|cm|m|in|inch|inches|ft|px|hz|Hz|GB|TB|gb|tb|W|V|MP|x)\b)/;

const BUNDLE_RE =
  /\b(?:bundle|starter\s+kit|combo)\b|\+\s*(?:bonus|extra|free|gift|charger|battery|case|bag|stand|headphones|stool|pedestal)\b|\bwith\s+(?:free|bonus)\b/i;

const REFURBISHED_RE = /\b(?:refurbished|renewed|reconditioned)\b/i;
const OPEN_BOX_RE = /\b(?:open[\s-]box|ex[\s-]display)\b/i;
const USED_RE = /\b(?:used|pre[\s-]owned|second[\s-]hand)\b/i;

export function analyzeListingTitle(
  title: string,
  declaredCondition: OfferCondition | null,
): ListingAnalysis {
  let packCount = 1;

  const packOf = PACK_OF_RE.exec(title);
  const countPack = packOf === null ? COUNT_PACK_RE.exec(title) : null;
  const explicitDigits = packOf?.[1] ?? countPack?.[1];
  if (packOf !== null || countPack !== null) {
    const parsed = explicitDigits === undefined ? 1 : Number.parseInt(explicitDigits, 10);
    packCount = Math.max(1, parsed);
  } else if (TWIN_PACK_RE.test(title)) {
    packCount = 2;
  } else {
    const shorthand = SHORTHAND_MULTIPLIER_RE.exec(title);
    const captured = shorthand?.[1];
    if (captured !== undefined) {
      packCount = Math.max(1, Number.parseInt(captured, 10));
    }
  }

  const isBundle = BUNDLE_RE.test(title);

  let detectedCondition: OfferCondition = declaredCondition ?? "new";
  if (REFURBISHED_RE.test(title)) {
    detectedCondition = "refurbished";
  } else if (OPEN_BOX_RE.test(title)) {
    detectedCondition = "open_box";
  } else if (USED_RE.test(title)) {
    detectedCondition = "used";
  }

  return { packCount, isBundle, detectedCondition };
}
