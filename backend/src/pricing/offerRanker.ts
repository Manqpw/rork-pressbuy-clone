/**
 * Offer partitioner and ranker (SPEC S4).
 *
 * Every in-stock offer is normalised (GTIN-14, base MPN, pack/bundle/condition
 * guard, electrical compatibility), priced through the landed-cost engine and
 * either quarantined with exact reasons or partitioned into domestic
 * authorised, domestic 3P marketplace, or cross-border. Each bucket is sorted
 * ascending by (landedTotalEstimatedMinor, unitLandedCostMinor, offerId).
 *
 * Cross-store offers are never merged on GTIN alone: when the context carries
 * a reference GTIN-14 or base MPN, an offer whose normalised GTIN-14 or base
 * MPN is present and different is quarantined instead of merged. An offer with
 * no GTIN/MPN to compare is not quarantined for that reason alone.
 */
import type {
  PartitionBucket,
  PriceSource,
  RankedOffer,
  RankedOffers,
  RankingContext,
  RawVendorOffer,
  VendorPriceOffer,
} from "../types/contracts";
import { MARKET_CURRENCY } from "../types/contracts";
import { electricalWarnings, normalizeGtin, normalizeMpn } from "./gtinAndMpnNormalizer";
import { LandedCostEngine } from "./landedCostEngine";
import { formatMinor } from "./money";
import { analyzeListingTitle } from "./packAndBundleGuard";

export const QUARANTINE_BUNDLE = "BUNDLE_EXCLUDED";
export const QUARANTINE_PACK_COUNT = "PACK_COUNT_MISMATCH";
export const QUARANTINE_CONDITION = "NON_NEW_CONDITION";
export const QUARANTINE_VOLTAGE = "VOLTAGE_MISMATCH";
export const QUARANTINE_RESTRICTED = "RESTRICTED_CIRCULATION";
export const QUARANTINE_GTIN_MISMATCH = "GTIN14_MISMATCH";
export const QUARANTINE_MPN_MISMATCH = "BASE_MPN_MISMATCH";

function normalizeOrigin(originCountry: string): string {
  const upper = originCountry.trim().toUpperCase();
  return upper === "UK" ? "GB" : upper;
}

function compareRanked(a: RankedOffer, b: RankedOffer): number {
  if (a.landed.landedTotalEstimatedMinor !== b.landed.landedTotalEstimatedMinor) {
    return a.landed.landedTotalEstimatedMinor - b.landed.landedTotalEstimatedMinor;
  }
  if (a.landed.unitLandedCostMinor !== b.landed.unitLandedCostMinor) {
    return a.landed.unitLandedCostMinor - b.landed.unitLandedCostMinor;
  }
  if (a.offer.offerId < b.offer.offerId) {
    return -1;
  }
  if (a.offer.offerId > b.offer.offerId) {
    return 1;
  }
  return 0;
}

export class OfferRanker {
  readonly #engine: LandedCostEngine;

  public constructor(engine: LandedCostEngine = new LandedCostEngine()) {
    this.#engine = engine;
  }

  public rank(offers: readonly RawVendorOffer[], ctx: RankingContext): RankedOffers {
    const domesticAuthorized: RankedOffer[] = [];
    const domestic3p: RankedOffer[] = [];
    const crossBorder: RankedOffer[] = [];
    const quarantined: RankedOffer[] = [];

    for (const offer of offers) {
      if (!offer.inStock) {
        continue;
      }
      const gtin = normalizeGtin(offer.gtin);
      const mpn = normalizeMpn(offer.mpn);
      const guard = analyzeListingTitle(offer.title, offer.declaredCondition);
      const landed = this.#engine.calculateLandedCostSync(offer, ctx, {
        packCount: guard.packCount,
      });

      const reasons: string[] = [];
      if (guard.isBundle && !ctx.allowBundles) {
        reasons.push(QUARANTINE_BUNDLE);
      }
      if (guard.packCount !== ctx.targetPackCount) {
        reasons.push(QUARANTINE_PACK_COUNT);
      }
      if (guard.detectedCondition !== "new" && !ctx.allowNonNew) {
        reasons.push(QUARANTINE_CONDITION);
      }
      if (
        electricalWarnings(normalizeOrigin(offer.originCountry), ctx.destMarket, offer.taxCategory)
          .includes("VOLTAGE_MISMATCH")
      ) {
        reasons.push(QUARANTINE_VOLTAGE);
      }
      if (gtin?.isRestrictedCirculation === true) {
        reasons.push(QUARANTINE_RESTRICTED);
      }
      if (ctx.referenceGtin14 !== null && gtin !== null && gtin.gtin14 !== ctx.referenceGtin14) {
        reasons.push(QUARANTINE_GTIN_MISMATCH);
      }
      const baseMpn = mpn?.baseModel ?? null;
      if (ctx.referenceBaseMpn !== null && baseMpn !== null && baseMpn !== ctx.referenceBaseMpn) {
        reasons.push(QUARANTINE_MPN_MISMATCH);
      }

      let bucket: PartitionBucket;
      if (reasons.length > 0) {
        bucket = "quarantined";
      } else if (normalizeOrigin(offer.originCountry) !== ctx.destMarket) {
        bucket = "cross_border";
      } else if (offer.sellerTier === "marketplace_3p") {
        bucket = "domestic_3p";
      } else if (offer.sellerTier === "cross_border_grey") {
        bucket = "cross_border";
      } else {
        bucket = "domestic_authorized";
      }

      const ranked: RankedOffer = {
        offer,
        bucket,
        landed,
        gtin14: gtin?.gtin14 ?? null,
        baseMpn,
        packCount: guard.packCount,
        isBundle: guard.isBundle,
        detectedCondition: guard.detectedCondition,
        quarantineReasons: reasons,
      };
      if (bucket === "quarantined") {
        quarantined.push(ranked);
      } else if (bucket === "domestic_authorized") {
        domesticAuthorized.push(ranked);
      } else if (bucket === "domestic_3p") {
        domestic3p.push(ranked);
      } else {
        crossBorder.push(ranked);
      }
    }

    domesticAuthorized.sort(compareRanked);
    domestic3p.sort(compareRanked);
    crossBorder.sort(compareRanked);
    quarantined.sort(compareRanked);

    return {
      domesticAuthorized,
      domestic3p,
      crossBorder,
      quarantined,
    };
  }

  /** Async variant for engines built with async FX / tax providers. */
  public async rankAsync(
    offers: readonly RawVendorOffer[],
    ctx: RankingContext,
  ): Promise<RankedOffers> {
    // Route through the synchronous path by first resolving landed costs with
    // the async entry point would require duplicating the guard logic, so this
    // method prices each offer asynchronously and reuses the same partition
    // rules via rank() semantics on precomputed costs.
    return this.#rankWithLanded(offers, ctx, async (offer, packCount) =>
      this.#engine.calculateLandedCost(offer, ctx, { packCount }),
    );
  }

  async #rankWithLanded(
    offers: readonly RawVendorOffer[],
    ctx: RankingContext,
    price: (
      offer: RawVendorOffer,
      packCount: number,
    ) => Promise<RankedOffer["landed"]>,
  ): Promise<RankedOffers> {
    const domesticAuthorized: RankedOffer[] = [];
    const domestic3p: RankedOffer[] = [];
    const crossBorder: RankedOffer[] = [];
    const quarantined: RankedOffer[] = [];
    for (const offer of offers) {
      if (!offer.inStock) {
        continue;
      }
      const gtin = normalizeGtin(offer.gtin);
      const mpn = normalizeMpn(offer.mpn);
      const guard = analyzeListingTitle(offer.title, offer.declaredCondition);
      const landed = await price(offer, guard.packCount);
      const reasons: string[] = [];
      if (guard.isBundle && !ctx.allowBundles) {
        reasons.push(QUARANTINE_BUNDLE);
      }
      if (guard.packCount !== ctx.targetPackCount) {
        reasons.push(QUARANTINE_PACK_COUNT);
      }
      if (guard.detectedCondition !== "new" && !ctx.allowNonNew) {
        reasons.push(QUARANTINE_CONDITION);
      }
      if (
        electricalWarnings(normalizeOrigin(offer.originCountry), ctx.destMarket, offer.taxCategory)
          .includes("VOLTAGE_MISMATCH")
      ) {
        reasons.push(QUARANTINE_VOLTAGE);
      }
      if (gtin?.isRestrictedCirculation === true) {
        reasons.push(QUARANTINE_RESTRICTED);
      }
      if (ctx.referenceGtin14 !== null && gtin !== null && gtin.gtin14 !== ctx.referenceGtin14) {
        reasons.push(QUARANTINE_GTIN_MISMATCH);
      }
      const baseMpn = mpn?.baseModel ?? null;
      if (ctx.referenceBaseMpn !== null && baseMpn !== null && baseMpn !== ctx.referenceBaseMpn) {
        reasons.push(QUARANTINE_MPN_MISMATCH);
      }
      let bucket: PartitionBucket;
      if (reasons.length > 0) {
        bucket = "quarantined";
      } else if (normalizeOrigin(offer.originCountry) !== ctx.destMarket) {
        bucket = "cross_border";
      } else if (offer.sellerTier === "marketplace_3p") {
        bucket = "domestic_3p";
      } else if (offer.sellerTier === "cross_border_grey") {
        bucket = "cross_border";
      } else {
        bucket = "domestic_authorized";
      }
      const ranked: RankedOffer = {
        offer,
        bucket,
        landed,
        gtin14: gtin?.gtin14 ?? null,
        baseMpn,
        packCount: guard.packCount,
        isBundle: guard.isBundle,
        detectedCondition: guard.detectedCondition,
        quarantineReasons: reasons,
      };
      if (bucket === "quarantined") {
        quarantined.push(ranked);
      } else if (bucket === "domestic_authorized") {
        domesticAuthorized.push(ranked);
      } else if (bucket === "domestic_3p") {
        domestic3p.push(ranked);
      } else {
        crossBorder.push(ranked);
      }
    }
    domesticAuthorized.sort(compareRanked);
    domestic3p.sort(compareRanked);
    crossBorder.sort(compareRanked);
    quarantined.sort(compareRanked);
    return { domesticAuthorized, domestic3p, crossBorder, quarantined };
  }
}

/** Rank with a default engine; see OfferRanker.rank. */
export function rankOffers(
  offers: readonly RawVendorOffer[],
  ctx: RankingContext,
  engine?: LandedCostEngine,
): RankedOffers {
  return new OfferRanker(engine).rank(offers, ctx);
}

/** Signed delta of an offer total against the baseline total, in destination minor units. */
export function deltaBadgeMinor(offerTotalMinor: number, baselineTotalMinor: number): number {
  return offerTotalMinor - baselineTotalMinor;
}

/** Formats a signed delta: "-A$24.00", "+A$12.00", or "A$0.00" for zero. */
export function formatDeltaBadge(
  deltaMinor: number,
  currency: RankedOffer["landed"]["currency"],
): string {
  if (deltaMinor === 0) {
    return formatMinor(0, currency);
  }
  if (deltaMinor < 0) {
    return `-${formatMinor(-deltaMinor, currency)}`;
  }
  return `+${formatMinor(deltaMinor, currency)}`;
}

/**
 * Badge for one ranked offer. Quarantined offers read "Quarantined"; the
 * selected offer reads "Selected"; every other offer is signed against the
 * selected offer total when a selection exists, otherwise against the
 * cheapest non-quarantined offer total. With no baseline the badge is empty.
 */
export function deltaBadgeFor(
  ranked: RankedOffer,
  all: RankedOffers,
  ctx: RankingContext,
): string {
  if (ranked.bucket === "quarantined") {
    return "Quarantined";
  }
  if (ctx.selectedOfferId !== null && ranked.offer.offerId === ctx.selectedOfferId) {
    return "Selected";
  }
  const pools: readonly (readonly RankedOffer[])[] = [
    all.domesticAuthorized,
    all.domestic3p,
    all.crossBorder,
  ];
  let baseline: number | null = null;
  if (ctx.selectedOfferId !== null) {
    for (const pool of pools) {
      const found = pool.find((entry) => entry.offer.offerId === ctx.selectedOfferId);
      if (found !== undefined) {
        baseline = found.landed.landedTotalEstimatedMinor;
        break;
      }
    }
  }
  if (baseline === null) {
    for (const pool of pools) {
      for (const entry of pool) {
        const total = entry.landed.landedTotalEstimatedMinor;
        if (baseline === null || total < baseline) {
          baseline = total;
        }
      }
    }
  }
  if (baseline === null) {
    return "";
  }
  return formatDeltaBadge(
    deltaBadgeMinor(ranked.landed.landedTotalEstimatedMinor, baseline),
    ranked.landed.currency,
  );
}

/**
 * Maps partitioned offers to the wire VendorPriceOffer shape, in bucket order
 * (domestic authorised, domestic 3P, cross-border, quarantined), each bucket
 * keeping its ranked order. priceSourceUsed comes from the landed breakdown.
 */
export function toVendorPriceOffers(
  ranked: RankedOffers,
  ctx: RankingContext,
): VendorPriceOffer[] {
  const pools: readonly (readonly RankedOffer[])[] = [
    ranked.domesticAuthorized,
    ranked.domestic3p,
    ranked.crossBorder,
    ranked.quarantined,
  ];
  const out: VendorPriceOffer[] = [];
  for (const pool of pools) {
    for (const entry of pool) {
      const { offer, landed } = entry;
      const taxAndDuty = landed.customsDutyMinor + landed.taxMinor + landed.govFeesMinor;
      out.push({
        id: offer.offerId,
        vendorName: offer.vendorName,
        vendorDomain: offer.vendorDomain,
        canonicalCheckoutUrl: offer.canonicalCheckoutUrl,
        affiliateOutboundUrl: offer.affiliateOutboundUrl,
        originCountry: offer.originCountry,
        bucket: entry.bucket,
        sellerTier: offer.sellerTier,
        priceSourceUsed: landed.priceSourceUsed satisfies PriceSource,
        itemPriceDisplay: formatMinor(landed.goodsFobMinor, landed.currency),
        shippingDisplay: formatMinor(landed.shippingMinor, landed.currency),
        taxAndDutyDisplay: formatMinor(taxAndDuty, landed.currency),
        landedTotalDisplay: formatMinor(landed.landedTotalEstimatedMinor, landed.currency),
        landedTotalMinor: landed.landedTotalEstimatedMinor,
        deltaBadge: deltaBadgeFor(entry, ranked, ctx),
        taxRegimeApplied: landed.taxRegimeApplied,
        warnings: [...landed.warnings],
        quarantineReasons: [...entry.quarantineReasons],
        estimatedDelivery: offer.estimatedDelivery,
        inStock: offer.inStock,
        isSelected: ctx.selectedOfferId !== null && offer.offerId === ctx.selectedOfferId,
        providerId: offer.providerId,
        breakdownLines: landed.lines.map((line) => ({ ...line })),
      });
    }
  }
  return out;
}

export { MARKET_CURRENCY };
