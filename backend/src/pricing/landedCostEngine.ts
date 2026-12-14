/**
 * Landed-cost engine (SPEC S4): deterministic US / UK / AU duty, tax, government
 * fee and carrier-fee maths plus FX conversion into the destination currency.
 *
 * All money maths is BigInt minor units with parts-per-million rates and
 * half-up rounding via money.ts. No floating point is used for money.
 * FX rates and US ZIP sales-tax rules are injected: through PricingContext
 * (fx table, usTaxRuleOverride) and/or through the small provider interfaces
 * exported here, which the providers workstream can satisfy with live or
 * offline adapters. A deterministic built-in ZIP table covers the prefixes
 * listed in SPEC S4.
 */
import type {
  CurrencyCode,
  FxTable,
  LandedCostBreakdown,
  LandedCostLine,
  Market,
  PriceSource,
  PricingContext,
  RawVendorOffer,
  UsZipTaxRule,
} from "../types/contracts";
import { MARKET_CURRENCY } from "../types/contracts";
import { electricalWarnings } from "./gtinAndMpnNormalizer";
import { convertMinor, formatMinor, mulPpmHalfUp, toSafeNumber } from "./money";

/** Injected FX source. Implementations may be live, cached or offline stand-ins. */
export interface FxRateProvider {
  getFxTable(): FxTable | Promise<FxTable>;
}

/** Injected US ZIP sales-tax source. Returning null means "use the next fallback". */
export interface UsZipTaxProvider {
  getTaxRule(postalCode: string): UsZipTaxRule | null | Promise<UsZipTaxRule | null>;
}

export interface LandedCostDependencies {
  readonly fxProvider?: FxRateProvider;
  readonly usZipTaxProvider?: UsZipTaxProvider;
}

export interface LandedCostOptions {
  /** Units in the pack the sticker price buys; unit landed cost divides by this. Default 1. */
  readonly packCount?: number;
}

export interface EffectivePrice {
  readonly minor: bigint;
  readonly source: PriceSource;
}

const PPM = 1_000_000n;
const GST_RATE_PPM = 100_000n; // 10%
const UK_VAT_RATE_PPM = 200_000n; // 20%
const AU_DEFAULT_DUTY_PPM = 50_000n; // 5%
const UK_DEFAULT_DUTY_PPM = 25_000n; // 2.5%

const AU_LVIG_LIMIT_MINOR = 100_000n; // A$1,000.00 FOB
const AU_IPC_LIMIT_MINOR = 1_000_000n; // A$10,000.00 FOB
const AU_IPC_STANDARD_MINOR = 5_000n; // A$50.00
const AU_IPC_HIGH_VALUE_MINOR = 15_200n; // A$152.00
const AU_DAFF_AIR_MINOR = 4_800n; // A$48.00
const AU_DAFF_SEA_MINOR = 7_100n; // A$71.00
const AU_CARRIER_ESTIMATE_MINOR = 4_500n; // A$45.00 estimated courier disbursement
const UK_POS_LIMIT_MINOR = 13_500n; // £135.00 FOB
const UK_CARRIER_FEE_MINOR = 1_200n; // £12.00 carrier clearance

export const AU_FTA_PARTNERS: ReadonlySet<string> = new Set([
  "US",
  "GB",
  "CN",
  "NZ",
  "JP",
  "KR",
  "SG",
  "CA",
  "VN",
  "MY",
  "TH",
  "ID",
]);

export const UK_FTA_PARTNERS: ReadonlySet<string> = new Set([
  "AU",
  "NZ",
  "EU",
  "DE",
  "FR",
  "IT",
  "ES",
  "NL",
  "IE",
  "JP",
  "CA",
]);

const UK_ZERO_RATED_CATEGORIES: ReadonlySet<RawVendorOffer["taxCategory"]> = new Set([
  "books",
  "children_apparel",
  "groceries",
]);

/**
 * Deterministic built-in US ZIP-prefix table from SPEC S4.
 * apparelExemptBelowMinor: strictly below this minor amount apparel is exempt;
 * 0 means all apparel is exempt; null means apparel is taxed.
 */
export const DEFAULT_US_ZIP_TAX_RULES: Readonly<Record<string, UsZipTaxRule>> = {
  "100": { zipPrefix: "100", ratePpm: 88_750, shippingTaxable: true, apparelExemptBelowMinor: 11_000, estimated: false },
  "941": { zipPrefix: "941", ratePpm: 86_250, shippingTaxable: false, apparelExemptBelowMinor: null, estimated: false },
  "900": { zipPrefix: "900", ratePpm: 95_000, shippingTaxable: false, apparelExemptBelowMinor: null, estimated: false },
  "787": { zipPrefix: "787", ratePpm: 82_500, shippingTaxable: true, apparelExemptBelowMinor: null, estimated: false },
  "606": { zipPrefix: "606", ratePpm: 102_500, shippingTaxable: false, apparelExemptBelowMinor: null, estimated: false },
  "981": { zipPrefix: "981", ratePpm: 103_500, shippingTaxable: true, apparelExemptBelowMinor: null, estimated: false },
  "191": { zipPrefix: "191", ratePpm: 80_000, shippingTaxable: true, apparelExemptBelowMinor: 0, estimated: false },
  "972": { zipPrefix: "972", ratePpm: 0, shippingTaxable: false, apparelExemptBelowMinor: 0, estimated: false },
  "198": { zipPrefix: "198", ratePpm: 0, shippingTaxable: false, apparelExemptBelowMinor: 0, estimated: false },
};

/** National fallback (7.25%) used for unknown ZIP prefixes; emits US_TAX_ESTIMATED. */
export const US_NATIONAL_FALLBACK_TAX_RULE: UsZipTaxRule = {
  zipPrefix: "",
  ratePpm: 72_500,
  shippingTaxable: true,
  apparelExemptBelowMinor: null,
  estimated: true,
};

/** Built-in provider over DEFAULT_US_ZIP_TAX_RULES; never returns null. */
export const defaultUsZipTaxProvider: UsZipTaxProvider = {
  getTaxRule(postalCode: string): UsZipTaxRule {
    return lookupUsZipTaxRule(postalCode);
  },
};

export function lookupUsZipTaxRule(postalCode: string): UsZipTaxRule {
  const digits = postalCode.replace(/[^0-9]/g, "");
  const prefix = digits.slice(0, 3);
  return DEFAULT_US_ZIP_TAX_RULES[prefix] ?? US_NATIONAL_FALLBACK_TAX_RULE;
}

function toMinorBigInt(value: number, field: string): bigint {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${field} must be an integer number of minor units, got ${String(value)}`);
  }
  if (value < 0) {
    throw new RangeError(`${field} must not be negative, got ${String(value)}`);
  }
  return BigInt(value);
}

function ratePpmToBigInt(value: number, field: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a non-negative integer ppm rate, got ${String(value)}`);
  }
  return BigInt(value);
}

/**
 * Half-up integer division for non-negative BigInts:
 * floor((2a + b) / (2b)). Used for the tax contained in an inclusive sticker
 * and for unit landed cost.
 */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new Error("Denominator must be positive");
  }
  if (numerator < 0n) {
    throw new RangeError("divRoundHalfUp requires a non-negative numerator");
  }
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** Tax contained in a tax-inclusive amount: amount * rate / (1 + rate), half-up. */
function includedTaxMinor(baseMinor: bigint, ratePpm: bigint): bigint {
  if (ratePpm === 0n) {
    return 0n;
  }
  return divRoundHalfUp(baseMinor * ratePpm, PPM + ratePpm);
}

function normalizeOrigin(originCountry: string): string {
  const upper = originCountry.trim().toUpperCase();
  return upper === "UK" ? "GB" : upper;
}

/**
 * Lowest trustworthy sticker price. Standard always counts; discounted and
 * verified-coupon prices count when present; club price counts only when
 * includeClubPricing is true. Ties keep the earlier source in that order.
 * Unverified promo banners never reach this function: they have no field.
 */
export function effectivePriceMinor(
  offer: RawVendorOffer,
  includeClubPricing: boolean,
): EffectivePrice {
  const candidates: EffectivePrice[] = [
    { minor: toMinorBigInt(offer.priceStandardMinor, "priceStandardMinor"), source: "standard" },
  ];
  if (offer.priceDiscountedMinor !== null) {
    candidates.push({
      minor: toMinorBigInt(offer.priceDiscountedMinor, "priceDiscountedMinor"),
      source: "discounted",
    });
  }
  if (offer.priceCouponVerifiedMinor !== null) {
    candidates.push({
      minor: toMinorBigInt(offer.priceCouponVerifiedMinor, "priceCouponVerifiedMinor"),
      source: "verified_coupon",
    });
  }
  if (includeClubPricing && offer.priceClubMinor !== null) {
    candidates.push({
      minor: toMinorBigInt(offer.priceClubMinor, "priceClubMinor"),
      source: "club_member",
    });
  }
  let best = candidates[0] as EffectivePrice;
  for (const candidate of candidates) {
    if (candidate.minor < best.minor) {
      best = candidate;
    }
  }
  return best;
}

interface MoneyParts {
  readonly goods: bigint;
  readonly shipping: bigint;
  readonly insurance: bigint;
  readonly priceSourceUsed: PriceSource;
}

interface RegimeResult {
  readonly duty: bigint;
  readonly taxAdded: bigint;
  readonly taxIncluded: bigint;
  readonly govFees: bigint;
  readonly carrierFee: bigint;
  readonly beforeCarrier: bigint;
  readonly estimated: bigint;
  readonly regime: string;
  readonly warnings: string[];
  readonly showDutyLine: boolean;
  readonly showTaxLine: boolean;
  readonly taxLineIncludedInSticker: boolean;
  readonly taxLabel: string;
  readonly ipc: bigint;
  readonly daff: bigint;
}

export class LandedCostEngine {
  readonly #fxProvider: FxRateProvider | undefined;
  readonly #usZipTaxProvider: UsZipTaxProvider | undefined;

  public constructor(deps: LandedCostDependencies = {}) {
    this.#fxProvider = deps.fxProvider;
    this.#usZipTaxProvider = deps.usZipTaxProvider;
  }

  /**
   * Async entry point: an injected FxRateProvider beats ctx.fx, and an
   * injected UsZipTaxProvider beats ctx.usTaxRuleOverride, which beats the
   * built-in ZIP table.
   */
  public async calculateLandedCost(
    offer: RawVendorOffer,
    ctx: PricingContext,
    options: LandedCostOptions = {},
  ): Promise<LandedCostBreakdown> {
    const fx = this.#fxProvider === undefined ? ctx.fx : await this.#fxProvider.getFxTable();
    let taxRule: UsZipTaxRule | undefined;
    if (this.#usZipTaxProvider !== undefined) {
      taxRule = (await this.#usZipTaxProvider.getTaxRule(ctx.postalCode)) ?? undefined;
    }
    taxRule ??= ctx.usTaxRuleOverride ?? undefined;
    return this.#build(offer, ctx, fx, taxRule, options.packCount);
  }

  /**
   * Synchronous entry point using ctx.fx and ctx.usTaxRuleOverride (or the
   * built-in ZIP table). Injected providers are not consulted here because
   * they may be async; use calculateLandedCost for those.
   */
  public calculateLandedCostSync(
    offer: RawVendorOffer,
    ctx: PricingContext,
    options: LandedCostOptions = {},
  ): LandedCostBreakdown {
    return this.#build(offer, ctx, ctx.fx, ctx.usTaxRuleOverride ?? undefined, options.packCount);
  }

  #build(
    offer: RawVendorOffer,
    ctx: PricingContext,
    fx: FxTable,
    taxRuleOverride: UsZipTaxRule | undefined,
    packCountInput: number | undefined,
  ): LandedCostBreakdown {
    const packCount = packCountInput ?? 1;
    if (!Number.isSafeInteger(packCount) || packCount < 1) {
      throw new RangeError(`packCount must be a positive integer, got ${String(packCount)}`);
    }
    const destCurrency: CurrencyCode = MARKET_CURRENCY[ctx.destMarket];
    const spread = ratePpmToBigInt(ctx.cardFxSpreadPpm, "cardFxSpreadPpm");
    const price = effectivePriceMinor(offer, ctx.includeClubPricing);
    const parts: MoneyParts = {
      goods: convertMinor(price.minor, offer.currency, destCurrency, fx, spread),
      shipping: convertMinor(
        toMinorBigInt(offer.shippingMinor, "shippingMinor"),
        offer.currency,
        destCurrency,
        fx,
        spread,
      ),
      insurance: convertMinor(
        toMinorBigInt(offer.insuranceMinor, "insuranceMinor"),
        offer.currency,
        destCurrency,
        fx,
        spread,
      ),
      priceSourceUsed: price.source,
    };
    const origin = normalizeOrigin(offer.originCountry);
    const warnings: string[] = electricalWarnings(origin, ctx.destMarket, offer.taxCategory);
    const result =
      ctx.destMarket === "AU"
        ? calcAu(offer, origin, parts.goods, parts.shipping, parts.insurance)
        : ctx.destMarket === "GB"
          ? calcUk(offer, origin, parts.goods, parts.shipping, parts.insurance)
          : calcUs(offer, origin, parts.goods, parts.shipping, parts.insurance, ctx, taxRuleOverride);
    warnings.push(...result.warnings);

    const unit =
      packCount === 1 ? result.estimated : divRoundHalfUp(result.estimated, BigInt(packCount));

    return {
      currency: destCurrency,
      priceSourceUsed: parts.priceSourceUsed,
      goodsFobMinor: toSafeNumber(parts.goods),
      shippingMinor: toSafeNumber(parts.shipping),
      insuranceMinor: toSafeNumber(parts.insurance),
      customsDutyMinor: toSafeNumber(result.duty),
      taxMinor: toSafeNumber(result.taxAdded),
      taxIncludedInStickerMinor: toSafeNumber(result.taxIncluded),
      govFeesMinor: toSafeNumber(result.govFees),
      carrierFeeMinor: toSafeNumber(result.carrierFee),
      landedTotalBeforeCarrierFeeMinor: toSafeNumber(result.beforeCarrier),
      landedTotalEstimatedMinor: toSafeNumber(result.estimated),
      unitLandedCostMinor: toSafeNumber(unit),
      packCount,
      taxRegimeApplied: result.regime,
      warnings,
      lines: buildLines(destCurrency, parts, result),
    };
  }
}

function buildLines(
  currency: CurrencyCode,
  parts: MoneyParts,
  result: RegimeResult,
): LandedCostLine[] {
  const lines: LandedCostLine[] = [
    {
      key: "goods",
      label: "Goods (FOB)",
      amountMinor: toSafeNumber(parts.goods),
      display: formatMinor(parts.goods, currency),
      includedInSticker: false,
    },
    {
      key: "shipping",
      label: "Shipping",
      amountMinor: toSafeNumber(parts.shipping),
      display: formatMinor(parts.shipping, currency),
      includedInSticker: false,
    },
    {
      key: "insurance",
      label: "Insurance",
      amountMinor: toSafeNumber(parts.insurance),
      display: formatMinor(parts.insurance, currency),
      includedInSticker: false,
    },
  ];
  if (result.showDutyLine) {
    lines.push({
      key: "duty",
      label: "Customs duty",
      amountMinor: toSafeNumber(result.duty),
      display: formatMinor(result.duty, currency),
      includedInSticker: false,
    });
  }
  if (result.showTaxLine) {
    const amount = result.taxLineIncludedInSticker ? result.taxIncluded : result.taxAdded;
    lines.push({
      key: "tax",
      label: result.taxLineIncludedInSticker ? `${result.taxLabel}, included` : result.taxLabel,
      amountMinor: toSafeNumber(amount),
      display: formatMinor(amount, currency),
      includedInSticker: result.taxLineIncludedInSticker,
    });
  }
  if (result.ipc > 0n) {
    lines.push({
      key: "abf_ipc",
      label: "ABF Import Processing Charge",
      amountMinor: toSafeNumber(result.ipc),
      display: formatMinor(result.ipc, currency),
      includedInSticker: false,
    });
  }
  if (result.daff > 0n) {
    lines.push({
      key: "daff_biosecurity",
      label: "DAFF biosecurity charge",
      amountMinor: toSafeNumber(result.daff),
      display: formatMinor(result.daff, currency),
      includedInSticker: false,
    });
  }
  if (result.carrierFee > 0n) {
    lines.push({
      key: "carrier_clearance",
      label: "Carrier clearance fee (estimated)",
      amountMinor: toSafeNumber(result.carrierFee),
      display: formatMinor(result.carrierFee, currency),
      includedInSticker: false,
    });
  }
  return lines;
}

function customDutyPpm(offer: RawVendorOffer): bigint | null {
  return offer.customDutyRatePpm === null
    ? null
    : ratePpmToBigInt(offer.customDutyRatePpm, "customDutyRatePpm");
}

function calcAu(
  offer: RawVendorOffer,
  origin: string,
  goods: bigint,
  shipping: bigint,
  insurance: bigint,
): RegimeResult {
  if (origin === "AU") {
    const warnings: string[] = [];
    if (offer.sellerTier === "marketplace_3p") {
      warnings.push("AU_3P_MARKETPLACE_SELLER");
    }
    const total = goods + shipping + insurance;
    return {
      duty: 0n,
      taxAdded: 0n,
      taxIncluded: includedTaxMinor(goods, GST_RATE_PPM),
      govFees: 0n,
      carrierFee: 0n,
      beforeCarrier: total,
      estimated: total,
      regime: "AU_DOMESTIC_GST_INCLUDED",
      warnings,
      showDutyLine: false,
      showTaxLine: true,
      taxLineIncludedInSticker: true,
      taxLabel: "GST (10%)",
      ipc: 0n,
      daff: 0n,
    };
  }

  const warnings: string[] = ["CROSS_BORDER_IMPORT:non_domestic_acl_warranty_risk"];
  const base = goods + shipping + insurance;

  if (goods <= AU_LVIG_LIMIT_MINOR) {
    const included = offer.taxIncludedInSticker === true;
    const gst = included ? 0n : mulPpmHalfUp(base, GST_RATE_PPM);
    const total = base + gst;
    return {
      duty: 0n,
      taxAdded: gst,
      taxIncluded: included ? includedTaxMinor(base, GST_RATE_PPM) : 0n,
      govFees: 0n,
      carrierFee: 0n,
      beforeCarrier: total,
      estimated: total,
      regime: "AU_IMPORT_LVIG_LE_1000_FOB",
      warnings,
      showDutyLine: false,
      showTaxLine: true,
      taxLineIncludedInSticker: included,
      taxLabel: "GST (10%)",
      ipc: 0n,
      daff: 0n,
    };
  }

  const ftaZero = offer.ftaOriginClaimed && AU_FTA_PARTNERS.has(origin);
  const dutyRate = ftaZero ? 0n : (customDutyPpm(offer) ?? AU_DEFAULT_DUTY_PPM);
  const duty = mulPpmHalfUp(goods, dutyRate);
  const voti = goods + duty + shipping + insurance;
  const gst = mulPpmHalfUp(voti, GST_RATE_PPM);
  const ipc = goods >= AU_IPC_LIMIT_MINOR ? AU_IPC_HIGH_VALUE_MINOR : AU_IPC_STANDARD_MINOR;
  const daff = offer.shippingMode === "sea" ? AU_DAFF_SEA_MINOR : AU_DAFF_AIR_MINOR;
  const beforeCarrier = voti + gst + ipc + daff;
  warnings.push("AU_N10_FULL_IMPORT:carrier_brokerage_estimated_separately");
  return {
    duty,
    taxAdded: gst,
    taxIncluded: 0n,
    govFees: ipc + daff,
    carrierFee: AU_CARRIER_ESTIMATE_MINOR,
    beforeCarrier,
    estimated: beforeCarrier + AU_CARRIER_ESTIMATE_MINOR,
    regime: "AU_IMPORT_N10_GT_1000_FOB",
    warnings,
    showDutyLine: true,
    showTaxLine: true,
    taxLineIncludedInSticker: false,
    taxLabel: "GST (10%)",
    ipc,
    daff,
  };
}

function calcUk(
  offer: RawVendorOffer,
  origin: string,
  goods: bigint,
  shipping: bigint,
  insurance: bigint,
): RegimeResult {
  const zeroRated = UK_ZERO_RATED_CATEGORIES.has(offer.taxCategory);
  const vatRate = zeroRated ? 0n : UK_VAT_RATE_PPM;
  const taxLabel = zeroRated ? "VAT (0%)" : "VAT (20%)";

  if (origin === "GB") {
    const total = goods + shipping + insurance;
    return {
      duty: 0n,
      taxAdded: 0n,
      taxIncluded: includedTaxMinor(goods, vatRate),
      govFees: 0n,
      carrierFee: 0n,
      beforeCarrier: total,
      estimated: total,
      regime: "UK_DOMESTIC_VAT_INCLUDED",
      warnings: [],
      showDutyLine: false,
      showTaxLine: true,
      taxLineIncludedInSticker: true,
      taxLabel,
      ipc: 0n,
      daff: 0n,
    };
  }

  const warnings: string[] = ["CROSS_BORDER_IMPORT:non_gb_warranty_risk"];
  const cif = goods + shipping + insurance;

  if (goods <= UK_POS_LIMIT_MINOR) {
    const included = offer.taxIncludedInSticker === true;
    const vat = included ? 0n : mulPpmHalfUp(cif, vatRate);
    const total = cif + vat;
    return {
      duty: 0n,
      taxAdded: vat,
      taxIncluded: included ? includedTaxMinor(cif, vatRate) : 0n,
      govFees: 0n,
      carrierFee: 0n,
      beforeCarrier: total,
      estimated: total,
      regime: "UK_IMPORT_POS_VAT_LE_135",
      warnings,
      showDutyLine: false,
      showTaxLine: true,
      taxLineIncludedInSticker: included,
      taxLabel,
      ipc: 0n,
      daff: 0n,
    };
  }

  const ftaZero = offer.ftaOriginClaimed && UK_FTA_PARTNERS.has(origin);
  const dutyRate = ftaZero ? 0n : (customDutyPpm(offer) ?? UK_DEFAULT_DUTY_PPM);
  const duty = mulPpmHalfUp(cif, dutyRate);
  const importVat = mulPpmHalfUp(cif + duty, vatRate);
  const beforeCarrier = cif + duty + importVat;
  warnings.push("UK_IMPORT_GT_135:vat_and_duty_billed_on_delivery");
  return {
    duty,
    taxAdded: importVat,
    taxIncluded: 0n,
    govFees: 0n,
    carrierFee: UK_CARRIER_FEE_MINOR,
    beforeCarrier,
    estimated: beforeCarrier + UK_CARRIER_FEE_MINOR,
    regime: "UK_IMPORT_DUTY_AND_VAT_GT_135",
    warnings,
    showDutyLine: true,
    showTaxLine: true,
    taxLineIncludedInSticker: false,
    taxLabel,
    ipc: 0n,
    daff: 0n,
  };
}

function calcUs(
  offer: RawVendorOffer,
  origin: string,
  goods: bigint,
  shipping: bigint,
  insurance: bigint,
  ctx: PricingContext,
  taxRuleOverride: UsZipTaxRule | undefined,
): RegimeResult {
  const rule: UsZipTaxRule = taxRuleOverride ?? lookupUsZipTaxRule(ctx.postalCode);
  const warnings: string[] = [];
  if (rule.estimated) {
    warnings.push("US_TAX_ESTIMATED");
  }
  const prefixLabel = rule.zipPrefix === "" ? "ESTIMATED" : rule.zipPrefix;

  const apparelExempt =
    (offer.taxCategory === "apparel" || offer.taxCategory === "children_apparel") &&
    rule.apparelExemptBelowMinor !== null &&
    (rule.apparelExemptBelowMinor === 0 || goods < BigInt(rule.apparelExemptBelowMinor));
  const taxableGoods = apparelExempt ? 0n : goods;
  const taxableBase = taxableGoods + (rule.shippingTaxable ? shipping : 0n);
  const salesTax = mulPpmHalfUp(taxableBase, ratePpmToBigInt(rule.ratePpm, "ratePpm"));

  let duty = 0n;
  let regime = `US_DOMESTIC_SALES_TAX_${prefixLabel}`;
  if (origin !== "US") {
    warnings.push("US_CROSS_BORDER_IMPORT:verify_tariff_and_brokerage");
    const custom = customDutyPpm(offer);
    duty = custom === null ? 0n : mulPpmHalfUp(goods, custom);
    regime = `US_IMPORT_PLUS_SALES_TAX_${prefixLabel}`;
  }

  const total = goods + shipping + insurance + duty + salesTax;
  return {
    duty,
    taxAdded: salesTax,
    taxIncluded: 0n,
    govFees: 0n,
    carrierFee: 0n,
    beforeCarrier: total,
    estimated: total,
    regime,
    warnings,
    showDutyLine: origin !== "US",
    showTaxLine: true,
    taxLineIncludedInSticker: false,
    taxLabel: "Sales tax",
    ipc: 0n,
    daff: 0n,
  };
}

/** Convenience one-shot using the synchronous path (ctx carries fx and any tax override). */
export function computeLandedCost(
  offer: RawVendorOffer,
  ctx: PricingContext,
  options: LandedCostOptions = {},
): LandedCostBreakdown {
  return new LandedCostEngine().calculateLandedCostSync(offer, ctx, options);
}

/** Market type re-exported for callers that only import the pricing entry point. */
export type { Market };
