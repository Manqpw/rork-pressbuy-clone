import { describe, expect, test } from "bun:test";
import type {
  CurrencyCode,
  FxTable,
  Market,
  PricingContext,
  RankingContext,
  RawVendorOffer,
  TaxCategory,
} from "../src/pricing/index";
import {
  LandedCostEngine,
  OfferRanker,
  analyzeListingTitle,
  computeLandedCost,
  convertMinor,
  defaultUsZipTaxProvider,
  deltaBadgeFor,
  electricalWarnings,
  effectivePriceMinor,
  formatDeltaBadge,
  formatMinor,
  lookupUsZipTaxRule,
  mulPpmHalfUp,
  normalizeGtin,
  normalizeMpn,
  rankOffers,
  toVendorPriceOffers,
} from "../src/pricing/index";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FX_IDENTITY: FxTable = {
  ratesToUsdPpm: { USD: 1_000_000, AUD: 1_000_000, GBP: 1_000_000 },
  source: "test-identity",
  fetchedAtEpochSec: 0,
};

function makeOffer(overrides: Partial<RawVendorOffer> = {}): RawVendorOffer {
  return {
    offerId: "offer-1",
    providerId: "test",
    vendorName: "Test Vendor",
    vendorDomain: "vendor.example",
    sellerTier: "authorized_domestic",
    originCountry: "AU",
    title: "Test Product",
    brand: "TestBrand",
    gtin: null,
    mpn: null,
    currency: "AUD",
    priceStandardMinor: 20_000,
    priceDiscountedMinor: null,
    priceCouponVerifiedMinor: null,
    priceClubMinor: null,
    shippingMinor: 0,
    insuranceMinor: 0,
    shippingMode: "air",
    taxIncludedInSticker: null,
    ftaOriginClaimed: false,
    customDutyRatePpm: null,
    taxCategory: "standard",
    declaredCondition: null,
    inStock: true,
    estimatedDelivery: "2-4 days",
    productImageUrl: null,
    canonicalCheckoutUrl: "https://vendor.example/item",
    affiliateOutboundUrl: null,
    ...overrides,
  };
}

function makeCtx(overrides: Partial<PricingContext> = {}): PricingContext {
  return {
    destMarket: "AU",
    postalCode: "2000",
    includeClubPricing: false,
    cardFxSpreadPpm: 0,
    fx: FX_IDENTITY,
    usTaxRuleOverride: null,
    ...overrides,
  };
}

function makeRankingCtx(overrides: Partial<RankingContext> = {}): RankingContext {
  return {
    ...makeCtx(),
    targetPackCount: 1,
    allowBundles: false,
    allowNonNew: false,
    selectedOfferId: null,
    referenceGtin14: null,
    referenceBaseMpn: null,
    ...overrides,
  };
}

/** Builds a GTIN-14 with a correct GS1 Mod-10 check digit from its first 13 digits. */
function gtin14WithCheck(first13: string): string {
  let total = 0;
  for (let i = 0; i < 13; i += 1) {
    total += Number(first13[i]) * (i % 2 === 0 ? 3 : 1);
  }
  return `${first13}${String((10 - (total % 10)) % 10)}`;
}

const AU = makeCtx({ destMarket: "AU" });
const GB = makeCtx({ destMarket: "GB", postalCode: "SW1A1AA" });
const US = makeCtx({ destMarket: "US", postalCode: "94107" });

// ---------------------------------------------------------------------------
// money.ts
// ---------------------------------------------------------------------------

describe("money", () => {
  test("mulPpmHalfUp rounds half up, including exact halves and negatives", () => {
    expect(mulPpmHalfUp(1n, 500_000n)).toBe(1n);
    expect(mulPpmHalfUp(3n, 500_000n)).toBe(2n);
    expect(mulPpmHalfUp(5n, 100_000n)).toBe(1n);
    expect(mulPpmHalfUp(4n, 100_000n)).toBe(0n);
    expect(mulPpmHalfUp(-3n, 500_000n)).toBe(-2n);
    expect(mulPpmHalfUp(0n, 999_999n)).toBe(0n);
  });

  test("convertMinor converts through USD with exact half-up division", () => {
    const fx: FxTable = {
      ratesToUsdPpm: { USD: 1_000_000, AUD: 3_000_000 },
      source: "test",
      fetchedAtEpochSec: 0,
    };
    // 4 * 1_000_000 / 3_000_000 = 1.33 -> 1 (a truncated-half shortcut gives 2)
    expect(convertMinor(4n, "USD", "AUD", fx, 0n)).toBe(1n);
    // 5 * 1_000_000 / 3_000_000 = 1.67 -> 2
    expect(convertMinor(5n, "USD", "AUD", fx, 0n)).toBe(2n);
    // Same currency: unchanged, spread not applied.
    expect(convertMinor(12_345n, "AUD", "AUD", fx, 20_000n)).toBe(12_345n);
  });

  test("convertMinor applies the card spread only across currencies", () => {
    const fx: FxTable = {
      ratesToUsdPpm: { USD: 1_000_000, AUD: 650_000 },
      source: "test",
      fetchedAtEpochSec: 0,
    };
    expect(convertMinor(65_000n, "USD", "AUD", fx, 0n)).toBe(100_000n);
    expect(convertMinor(65_000n, "USD", "AUD", fx, 20_000n)).toBe(102_000n);
  });

  test("formatMinor renders grouped minor units per currency", () => {
    expect(formatMinor(25300, "AUD")).toBe("A$253.00");
    expect(formatMinor(123456789n, "GBP")).toBe("£1,234,567.89");
    expect(formatMinor(-500, "USD")).toBe("-$5.00");
    expect(formatMinor(0, "AUD")).toBe("A$0.00");
    expect(formatMinor(5, "AUD")).toBe("A$0.05");
  });

  test("formatDeltaBadge signs deltas", () => {
    expect(formatDeltaBadge(-2400, "AUD")).toBe("-A$24.00");
    expect(formatDeltaBadge(1200, "AUD")).toBe("+A$12.00");
    expect(formatDeltaBadge(0, "AUD")).toBe("A$0.00");
  });
});

// ---------------------------------------------------------------------------
// GTIN / MPN normalisation (SPEC S4 #6)
// ---------------------------------------------------------------------------

describe("gtinAndMpnNormalizer", () => {
  test("validates GS1 Mod-10 and left-pads to 14", () => {
    expect(normalizeGtin("4006381333931")).toEqual({
      gtin14: "04006381333931",
      isRestrictedCirculation: false,
    });
    expect(normalizeGtin("04006381333931")?.gtin14).toBe("04006381333931");
    expect(normalizeGtin("036000291452")?.gtin14).toBe("00036000291452");
  });

  test("rejects a bad check digit and bad lengths", () => {
    expect(normalizeGtin("4006381333932")).toBeNull();
    expect(normalizeGtin("12345")).toBeNull();
    expect(normalizeGtin(null)).toBeNull();
    expect(normalizeGtin("")).toBeNull();
  });

  test("flags restricted-circulation prefixes 02, 04 and 20-29; others pass", () => {
    expect(normalizeGtin(gtin14WithCheck("0020638133393"))?.isRestrictedCirculation).toBe(true);
    expect(normalizeGtin(gtin14WithCheck("0040638133393"))?.isRestrictedCirculation).toBe(true);
    expect(normalizeGtin(gtin14WithCheck("0200638133393"))?.isRestrictedCirculation).toBe(true);
    expect(normalizeGtin(gtin14WithCheck("0290638133393"))?.isRestrictedCirculation).toBe(true);
    expect(normalizeGtin(gtin14WithCheck("0190638133393"))?.isRestrictedCirculation).toBe(false);
    expect(normalizeGtin(gtin14WithCheck("0300638133393"))?.isRestrictedCirculation).toBe(false);
    expect(normalizeGtin(gtin14WithCheck("0951234567001"))?.isRestrictedCirculation).toBe(false);
  });

  test("Apple regional MPNs share one base model", () => {
    expect(normalizeMpn("MYW33LL/A")?.baseModel).toBe("MYW33");
    expect(normalizeMpn("MYW33B/A")?.baseModel).toBe("MYW33");
    expect(normalizeMpn("MYW33X/A")?.baseModel).toBe("MYW33");
    expect(normalizeMpn("MYW33LL/A")?.regionCode).toBe("US");
    expect(normalizeMpn("MYW33B/A")?.regionCode).toBe("GB");
    expect(normalizeMpn("MYW33X/A")?.regionCode).toBe("AU");
  });

  test("slash colour codes split base and colour", () => {
    const sony = normalizeMpn("WH-1000XM5/B");
    expect(sony?.baseModel).toBe("WH1000XM5");
    expect(sony?.colorCode).toBe("B");
  });

  test("trailing regional suffixes share one base model, UK maps to GB", () => {
    expect(normalizeMpn("WGG24400AU")?.baseModel).toBe("WGG24400");
    expect(normalizeMpn("WGG24400US")?.baseModel).toBe("WGG24400");
    expect(normalizeMpn("WGG24400UK")?.regionCode).toBe("GB");
    expect(normalizeMpn("  wgg24400au ")?.baseModel).toBe("WGG24400");
  });

  test("electrical guard: 110V<->230V mismatch, same-voltage plug warning", () => {
    expect(electricalWarnings("US", "AU", "appliance_mains")).toEqual(["VOLTAGE_MISMATCH"]);
    expect(electricalWarnings("AU", "US", "appliance_mains")).toEqual(["VOLTAGE_MISMATCH"]);
    expect(electricalWarnings("JP", "GB", "appliance_mains")).toEqual(["VOLTAGE_MISMATCH"]);
    expect(electricalWarnings("GB", "AU", "appliance_mains")).toEqual(["PLUG_TYPE_DIFFERENCE"]);
    expect(electricalWarnings("US", "CA", "appliance_mains")).toEqual(["PLUG_TYPE_DIFFERENCE"]);
    expect(electricalWarnings("US", "AU", "electronics")).toEqual([]);
    expect(electricalWarnings("AU", "AU", "appliance_mains")).toEqual([]);
    expect(electricalWarnings("UK", "GB", "appliance_mains")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// packAndBundleGuard (SPEC S4 #6)
// ---------------------------------------------------------------------------

describe("packAndBundleGuard", () => {
  test("dimensional x titles are not packs", () => {
    expect(analyzeListingTitle("24 x 36 Oak Poster Frame", null).packCount).toBe(1);
    expect(analyzeListingTitle("2560 x 1440 Gaming Monitor", null).packCount).toBe(1);
    expect(analyzeListingTitle("200 x 300 cm Rug", null).packCount).toBe(1);
    expect(analyzeListingTitle("Xbox Series X 2TB Console", null).packCount).toBe(1);
  });

  test("shorthand multipliers are packs", () => {
    expect(analyzeListingTitle("Aesop Hand Wash 500mL x 2", null).packCount).toBe(2);
    expect(analyzeListingTitle("Bosch Dust Bags x5", null).packCount).toBe(5);
    expect(analyzeListingTitle("Paper Towels × 12", null).packCount).toBe(12);
  });

  test("explicit pack phrases are packs", () => {
    expect(analyzeListingTitle("AA Batteries Pack of 8", null).packCount).toBe(8);
    expect(analyzeListingTitle("AA Batteries 8-pack", null).packCount).toBe(8);
    expect(analyzeListingTitle("AA Batteries 8 Pack", null).packCount).toBe(8);
    expect(analyzeListingTitle("Twin Pack Rotary Heads", null).packCount).toBe(2);
    expect(analyzeListingTitle("Case of 24 Soft Drinks", null).packCount).toBe(24);
  });

  test("bundles are detected", () => {
    expect(analyzeListingTitle("Dyson V15 Bundle", null).isBundle).toBe(true);
    expect(analyzeListingTitle("Drill Starter Kit", null).isBundle).toBe(true);
    expect(analyzeListingTitle("Camera Combo Deal", null).isBundle).toBe(true);
    expect(analyzeListingTitle("Phone + Bonus Case", null).isBundle).toBe(true);
    expect(analyzeListingTitle("Plain Phone", null).isBundle).toBe(false);
  });

  test("non-new conditions are detected from title, else declared", () => {
    expect(analyzeListingTitle("Refurbished iPhone 15", null).detectedCondition).toBe("refurbished");
    expect(analyzeListingTitle("Renewed AirPods", null).detectedCondition).toBe("refurbished");
    expect(analyzeListingTitle("Open-Box TV", null).detectedCondition).toBe("open_box");
    expect(analyzeListingTitle("Ex-Display Monitor", null).detectedCondition).toBe("open_box");
    expect(analyzeListingTitle("Used Bike Helmet", null).detectedCondition).toBe("used");
    expect(analyzeListingTitle("Pre-Owned Jacket", null).detectedCondition).toBe("used");
    expect(analyzeListingTitle("New Phone", "used").detectedCondition).toBe("used");
    expect(analyzeListingTitle("New Phone", null).detectedCondition).toBe("new");
  });
});

// ---------------------------------------------------------------------------
// Landed cost: Australia (SPEC S4 #1-3)
// ---------------------------------------------------------------------------

describe("landedCostEngine AU", () => {
  test("cross-border LVIG at or under A$1,000 FOB (SPEC #1)", () => {
    const offer = makeOffer({
      originCountry: "NZ",
      priceStandardMinor: 20_000,
      shippingMinor: 2_500,
      insuranceMinor: 500,
    });
    const landed = computeLandedCost(offer, AU);
    expect(landed.taxRegimeApplied).toBe("AU_IMPORT_LVIG_LE_1000_FOB");
    expect(landed.goodsFobMinor).toBe(20_000);
    expect(landed.customsDutyMinor).toBe(0);
    expect(landed.taxMinor).toBe(2_300); // 10% of 23,000
    expect(landed.landedTotalBeforeCarrierFeeMinor).toBe(25_300);
    expect(landed.landedTotalEstimatedMinor).toBe(25_300);
    expect(landed.govFeesMinor).toBe(0);
    expect(landed.carrierFeeMinor).toBe(0);
    expect(landed.warnings).toContain("CROSS_BORDER_IMPORT:non_domestic_acl_warranty_risk");
    const taxLine = landed.lines.find((line) => line.key === "tax");
    expect(taxLine?.amountMinor).toBe(2_300);
    expect(taxLine?.includedInSticker).toBe(false);
    expect(taxLine?.display).toBe("A$23.00");
  });

  test("N10 over A$1,000 with 5% default duty (SPEC #2)", () => {
    const offer = makeOffer({
      originCountry: "JP",
      taxCategory: "electronics",
      priceStandardMinor: 120_000,
      shippingMinor: 6_000,
      insuranceMinor: 1_500,
    });
    const landed = computeLandedCost(offer, AU);
    expect(landed.taxRegimeApplied).toBe("AU_IMPORT_N10_GT_1000_FOB");
    expect(landed.customsDutyMinor).toBe(6_000);
    expect(landed.taxMinor).toBe(13_350); // 10% of VoTI 133,500
    expect(landed.govFeesMinor).toBe(9_800); // 5,000 IPC + 4,800 DAFF air
    expect(landed.landedTotalBeforeCarrierFeeMinor).toBe(156_650);
    expect(landed.carrierFeeMinor).toBe(4_500);
    expect(landed.landedTotalEstimatedMinor).toBe(161_150);
    expect(landed.lines.map((line) => line.key)).toEqual([
      "goods",
      "shipping",
      "insurance",
      "duty",
      "tax",
      "abf_ipc",
      "daff_biosecurity",
      "carrier_clearance",
    ]);
  });

  test("N10 with AUSFTA 0% duty for a claimed US origin (SPEC #3)", () => {
    const offer = makeOffer({
      originCountry: "US",
      taxCategory: "electronics",
      ftaOriginClaimed: true,
      priceStandardMinor: 120_000,
      shippingMinor: 6_000,
      insuranceMinor: 1_500,
    });
    const landed = computeLandedCost(offer, AU);
    expect(landed.customsDutyMinor).toBe(0);
    expect(landed.taxMinor).toBe(12_750); // 10% of VoTI 127,500
    expect(landed.landedTotalBeforeCarrierFeeMinor).toBe(150_050);
    expect(landed.landedTotalEstimatedMinor).toBe(154_550);
  });

  test("FTA claim from a non-partner origin keeps the default duty", () => {
    const offer = makeOffer({
      originCountry: "IN",
      ftaOriginClaimed: true,
      priceStandardMinor: 120_000,
    });
    expect(computeLandedCost(offer, AU).customsDutyMinor).toBe(6_000);
  });

  test("custom duty ppm overrides the default but not a valid FTA zero", () => {
    const custom = makeOffer({
      originCountry: "JP",
      customDutyRatePpm: 10_000,
      priceStandardMinor: 120_000,
    });
    expect(computeLandedCost(custom, AU).customsDutyMinor).toBe(1_200);
    const fta = makeOffer({
      originCountry: "US",
      ftaOriginClaimed: true,
      customDutyRatePpm: 10_000,
      priceStandardMinor: 120_000,
    });
    expect(computeLandedCost(fta, AU).customsDutyMinor).toBe(0);
  });

  test("LVIG threshold: exactly A$1,000.00 is LVIG, one cent over is N10", () => {
    const at = makeOffer({
      originCountry: "NZ",
      priceStandardMinor: 100_000,
      shippingMinor: 2_500,
      insuranceMinor: 500,
    });
    const atLanded = computeLandedCost(at, AU);
    expect(atLanded.taxRegimeApplied).toBe("AU_IMPORT_LVIG_LE_1000_FOB");
    expect(atLanded.taxMinor).toBe(10_300);
    expect(atLanded.landedTotalEstimatedMinor).toBe(113_300);

    const below = makeOffer({
      originCountry: "NZ",
      priceStandardMinor: 99_999,
      shippingMinor: 2_500,
      insuranceMinor: 500,
    });
    const belowLanded = computeLandedCost(below, AU);
    expect(belowLanded.taxRegimeApplied).toBe("AU_IMPORT_LVIG_LE_1000_FOB");
    expect(belowLanded.taxMinor).toBe(10_300); // 10% of 102,999 = 10,299.9 -> 10,300
    expect(belowLanded.landedTotalEstimatedMinor).toBe(113_299);

    const over = makeOffer({
      originCountry: "NZ",
      priceStandardMinor: 100_001,
      shippingMinor: 2_500,
      insuranceMinor: 500,
    });
    const overLanded = computeLandedCost(over, AU);
    expect(overLanded.taxRegimeApplied).toBe("AU_IMPORT_N10_GT_1000_FOB");
    expect(overLanded.customsDutyMinor).toBe(5_000); // 5% of 100,001 = 5,000.05 -> 5,000
    expect(overLanded.taxMinor).toBe(10_800); // 10% of VoTI 108,001 = 10,800.1 -> 10,800
    expect(overLanded.landedTotalBeforeCarrierFeeMinor).toBe(128_601);
    expect(overLanded.landedTotalEstimatedMinor).toBe(133_101);
  });

  test("ABF IPC steps up at exactly A$10,000 FOB; sea DAFF is A$71", () => {
    const under = makeOffer({
      originCountry: "JP",
      shippingMode: "sea",
      priceStandardMinor: 999_999,
    });
    const underLanded = computeLandedCost(under, AU);
    expect(underLanded.customsDutyMinor).toBe(50_000);
    expect(underLanded.taxMinor).toBe(105_000);
    expect(underLanded.govFeesMinor).toBe(5_000 + 7_100);

    const at = makeOffer({ originCountry: "JP", priceStandardMinor: 1_000_000 });
    const atLanded = computeLandedCost(at, AU);
    expect(atLanded.govFeesMinor).toBe(15_200 + 4_800);
  });

  test("domestic AU: GST included in sticker, 3P warning for marketplace sellers", () => {
    const offer = makeOffer({
      originCountry: "AU",
      sellerTier: "marketplace_3p",
      priceStandardMinor: 11_000,
      shippingMinor: 1_000,
    });
    const landed = computeLandedCost(offer, AU);
    expect(landed.taxRegimeApplied).toBe("AU_DOMESTIC_GST_INCLUDED");
    expect(landed.taxMinor).toBe(0);
    expect(landed.taxIncludedInStickerMinor).toBe(1_000); // 11,000 / 11
    expect(landed.landedTotalEstimatedMinor).toBe(12_000);
    expect(landed.warnings).toContain("AU_3P_MARKETPLACE_SELLER");
    const taxLine = landed.lines.find((line) => line.key === "tax");
    expect(taxLine?.includedInSticker).toBe(true);
    expect(taxLine?.amountMinor).toBe(1_000);
  });

  test("LVIG GST already in the sticker is not added again", () => {
    const offer = makeOffer({
      originCountry: "NZ",
      taxIncludedInSticker: true,
      priceStandardMinor: 20_000,
      shippingMinor: 2_500,
      insuranceMinor: 500,
    });
    const landed = computeLandedCost(offer, AU);
    expect(landed.taxMinor).toBe(0);
    expect(landed.taxIncludedInStickerMinor).toBe(2_091); // 23,000 / 11 = 2,090.9 -> 2,091
    expect(landed.landedTotalEstimatedMinor).toBe(23_000);
  });

  test("appliance_mains voltage mismatch is surfaced in warnings", () => {
    const offer = makeOffer({
      originCountry: "US",
      taxCategory: "appliance_mains",
      priceStandardMinor: 5_000,
    });
    const landed = computeLandedCost(offer, AU);
    expect(landed.warnings).toContain("VOLTAGE_MISMATCH");
  });
});

// ---------------------------------------------------------------------------
// Landed cost: United Kingdom (SPEC S4 #4)
// ---------------------------------------------------------------------------

describe("landedCostEngine UK", () => {
  const cliffOffer: Partial<RawVendorOffer> = {
    originCountry: "US",
    currency: "GBP",
    priceStandardMinor: 14_000,
    shippingMinor: 1_500,
    insuranceMinor: 500,
  };

  test("over £135 cliff: 2.5% duty on CIF, 20% VAT on CIF+duty (SPEC #4)", () => {
    const landed = computeLandedCost(makeOffer(cliffOffer), GB);
    expect(landed.taxRegimeApplied).toBe("UK_IMPORT_DUTY_AND_VAT_GT_135");
    expect(landed.customsDutyMinor).toBe(400); // 2.5% of CIF 16,000
    expect(landed.taxMinor).toBe(3_280); // 20% of 16,400
    expect(landed.landedTotalBeforeCarrierFeeMinor).toBe(19_680);
    expect(landed.carrierFeeMinor).toBe(1_200);
    expect(landed.landedTotalEstimatedMinor).toBe(20_880);
    expect(landed.govFeesMinor).toBe(0);
  });

  test("£135 threshold: exactly £135.00 is POS VAT, one penny over is the cliff", () => {
    const at = computeLandedCost(
      makeOffer({ ...cliffOffer, priceStandardMinor: 13_500 }),
      GB,
    );
    expect(at.taxRegimeApplied).toBe("UK_IMPORT_POS_VAT_LE_135");
    expect(at.customsDutyMinor).toBe(0);
    expect(at.taxMinor).toBe(3_100); // 20% of 15,500
    expect(at.landedTotalEstimatedMinor).toBe(18_600);
    expect(at.carrierFeeMinor).toBe(0);

    const below = computeLandedCost(
      makeOffer({ ...cliffOffer, priceStandardMinor: 13_499 }),
      GB,
    );
    expect(below.taxMinor).toBe(3_100); // 20% of 15,499 = 3,099.8 -> 3,100
    expect(below.landedTotalEstimatedMinor).toBe(18_599);

    const over = computeLandedCost(
      makeOffer({ ...cliffOffer, priceStandardMinor: 13_501 }),
      GB,
    );
    expect(over.taxRegimeApplied).toBe("UK_IMPORT_DUTY_AND_VAT_GT_135");
    expect(over.customsDutyMinor).toBe(388); // 2.5% of 15,501 = 387.525 -> 388
    expect(over.taxMinor).toBe(3_178); // 20% of 15,889 = 3,177.8 -> 3,178
    expect(over.landedTotalBeforeCarrierFeeMinor).toBe(19_067);
    expect(over.landedTotalEstimatedMinor).toBe(20_267);
  });

  test("zero-rated books, children apparel and groceries pay no VAT (SPEC #4)", () => {
    const book = computeLandedCost(
      makeOffer({ ...cliffOffer, taxCategory: "books" }),
      GB,
    );
    expect(book.customsDutyMinor).toBe(400);
    expect(book.taxMinor).toBe(0);
    expect(book.landedTotalBeforeCarrierFeeMinor).toBe(16_400);

    const kids = computeLandedCost(
      makeOffer({
        originCountry: "US",
        currency: "GBP",
        taxCategory: "children_apparel",
        priceStandardMinor: 10_000,
        shippingMinor: 1_000,
      }),
      GB,
    );
    expect(kids.taxMinor).toBe(0);
    expect(kids.landedTotalEstimatedMinor).toBe(11_000);
    expect(kids.lines.find((line) => line.key === "tax")?.label).toBe("VAT (0%)");

    const groceries = computeLandedCost(
      makeOffer({
        originCountry: "US",
        currency: "GBP",
        taxCategory: "groceries",
        priceStandardMinor: 10_000,
        shippingMinor: 1_000,
      }),
      GB,
    );
    expect(groceries.taxMinor).toBe(0);
  });

  test("UK FTA zero duty when claimed from a partner origin", () => {
    const landed = computeLandedCost(
      makeOffer({ ...cliffOffer, originCountry: "DE", ftaOriginClaimed: true }),
      GB,
    );
    expect(landed.customsDutyMinor).toBe(0);
    expect(landed.taxMinor).toBe(3_200); // 20% of CIF 16,000
    expect(landed.landedTotalBeforeCarrierFeeMinor).toBe(19_200);
  });

  test("domestic GB: VAT included in sticker", () => {
    const landed = computeLandedCost(
      makeOffer({
        originCountry: "GB",
        currency: "GBP",
        priceStandardMinor: 12_000,
        shippingMinor: 600,
      }),
      GB,
    );
    expect(landed.taxRegimeApplied).toBe("UK_DOMESTIC_VAT_INCLUDED");
    expect(landed.taxMinor).toBe(0);
    expect(landed.taxIncludedInStickerMinor).toBe(2_000); // 12,000 / 6
    expect(landed.landedTotalEstimatedMinor).toBe(12_600);
  });

  test("POS VAT already in sticker is not added again", () => {
    const landed = computeLandedCost(
      makeOffer({
        originCountry: "US",
        currency: "GBP",
        taxIncludedInSticker: true,
        priceStandardMinor: 10_000,
        shippingMinor: 1_000,
      }),
      GB,
    );
    expect(landed.taxMinor).toBe(0);
    expect(landed.taxIncludedInStickerMinor).toBe(1_833); // 11,000 / 6 = 1,833.3 -> 1,833
    expect(landed.landedTotalEstimatedMinor).toBe(11_000);
  });
});

// ---------------------------------------------------------------------------
// Landed cost: United States (SPEC S4 #5)
// ---------------------------------------------------------------------------

describe("landedCostEngine US", () => {
  const usOffer = (overrides: Partial<RawVendorOffer> = {}): RawVendorOffer =>
    makeOffer({
      originCountry: "US",
      currency: "USD",
      priceStandardMinor: 50_000,
      shippingMinor: 1_500,
      ...overrides,
    });

  test("94107 CA shipping-exempt sales tax (SPEC #5)", () => {
    const landed = computeLandedCost(usOffer(), US);
    expect(landed.taxRegimeApplied).toBe("US_DOMESTIC_SALES_TAX_941");
    expect(landed.taxMinor).toBe(4_313); // 8.625% of 50,000 = 4,312.5 -> 4,313
    expect(landed.landedTotalEstimatedMinor).toBe(55_813);
    expect(landed.warnings).not.toContain("US_TAX_ESTIMATED");
  });

  test("10001 NY apparel under $110 is exempt (SPEC #5)", () => {
    const ctx = makeCtx({ destMarket: "US", postalCode: "10001" });
    const exempt = computeLandedCost(
      usOffer({ taxCategory: "apparel", priceStandardMinor: 10_999, shippingMinor: 0 }),
      ctx,
    );
    expect(exempt.taxMinor).toBe(0);
    expect(exempt.landedTotalEstimatedMinor).toBe(10_999);

    const atThreshold = computeLandedCost(
      usOffer({ taxCategory: "apparel", priceStandardMinor: 11_000, shippingMinor: 0 }),
      ctx,
    );
    expect(atThreshold.taxMinor).toBe(976); // 8.875% of 11,000 = 976.25 -> 976

    const kidsExempt = computeLandedCost(
      usOffer({ taxCategory: "children_apparel", priceStandardMinor: 10_999, shippingMinor: 0 }),
      ctx,
    );
    expect(kidsExempt.taxMinor).toBe(0);
  });

  test("NY shipping is taxable; case checks per ZIP table", () => {
    const ctx = makeCtx({ destMarket: "US", postalCode: "10001" });
    const landed = computeLandedCost(
      usOffer({ priceStandardMinor: 10_000, shippingMinor: 1_000 }),
      ctx,
    );
    expect(landed.taxMinor).toBe(976); // 8.875% of (10,000 + 1,000 shipping)
    expect(landed.landedTotalEstimatedMinor).toBe(11_976);

    const la = computeLandedCost(
      usOffer({ priceStandardMinor: 10_000, shippingMinor: 1_000 }),
      makeCtx({ destMarket: "US", postalCode: "90012" }),
    );
    expect(la.taxMinor).toBe(950); // 9.5% of goods only, shipping exempt
  });

  test("PA apparel is fully exempt; OR and DE are zero-rate", () => {
    const pa = computeLandedCost(
      usOffer({ taxCategory: "apparel", priceStandardMinor: 50_000, shippingMinor: 0 }),
      makeCtx({ destMarket: "US", postalCode: "19103" }),
    );
    expect(pa.taxMinor).toBe(0);

    const or = computeLandedCost(usOffer(), makeCtx({ destMarket: "US", postalCode: "97205" }));
    expect(or.taxMinor).toBe(0);
    expect(or.landedTotalEstimatedMinor).toBe(51_500);

    const de = computeLandedCost(usOffer(), makeCtx({ destMarket: "US", postalCode: "19801" }));
    expect(de.taxMinor).toBe(0);
  });

  test("unknown ZIP uses the 7.25% national fallback with US_TAX_ESTIMATED", () => {
    const landed = computeLandedCost(
      usOffer({ priceStandardMinor: 10_000, shippingMinor: 0 }),
      makeCtx({ destMarket: "US", postalCode: "99999" }),
    );
    expect(landed.taxMinor).toBe(725);
    expect(landed.warnings).toContain("US_TAX_ESTIMATED");
    expect(landed.taxRegimeApplied).toBe("US_DOMESTIC_SALES_TAX_ESTIMATED");
  });

  test("injected usTaxRuleOverride beats the built-in table", () => {
    const ctx = makeCtx({
      destMarket: "US",
      postalCode: "94107",
      usTaxRuleOverride: {
        zipPrefix: "999",
        ratePpm: 10_000,
        shippingTaxable: false,
        apparelExemptBelowMinor: null,
        estimated: false,
      },
    });
    const landed = computeLandedCost(
      usOffer({ priceStandardMinor: 10_000, shippingMinor: 5_000 }),
      ctx,
    );
    expect(landed.taxMinor).toBe(100); // 1% of goods only
  });

  test("custom duty applies to cross-border US imports only when supplied", () => {
    const ctx = makeCtx({ destMarket: "US", postalCode: "94107" });
    const noDuty = computeLandedCost(usOffer({ originCountry: "GB" }), ctx);
    expect(noDuty.customsDutyMinor).toBe(0);
    expect(noDuty.warnings).toContain("US_CROSS_BORDER_IMPORT:verify_tariff_and_brokerage");

    const withDuty = computeLandedCost(
      usOffer({ originCountry: "GB", customDutyRatePpm: 50_000 }),
      ctx,
    );
    expect(withDuty.customsDutyMinor).toBe(2_500); // 5% of 50,000 goods
    expect(withDuty.taxRegimeApplied).toBe("US_IMPORT_PLUS_SALES_TAX_941");
  });

  test("lookupUsZipTaxRule and the default provider share the table", () => {
    expect(lookupUsZipTaxRule("94107-1234").ratePpm).toBe(86_250);
    expect(lookupUsZipTaxRule("60614").shippingTaxable).toBe(false);
    expect(lookupUsZipTaxRule("00000").estimated).toBe(true);
    expect(defaultUsZipTaxProvider.getTaxRule("78704")).toMatchObject({ ratePpm: 82_500 });
  });
});

// ---------------------------------------------------------------------------
// Price-source isolation and FX (SPEC S4 #6, FX paragraph)
// ---------------------------------------------------------------------------

describe("price sources and FX", () => {
  const promoOffer = (overrides: Partial<RawVendorOffer> = {}): RawVendorOffer =>
    makeOffer({
      originCountry: "AU",
      priceStandardMinor: 20_000,
      priceDiscountedMinor: 18_000,
      priceCouponVerifiedMinor: 15_000,
      priceClubMinor: 12_000,
      ...overrides,
    });

  test("lowest allowed price wins; club only when opted in", () => {
    const landed = computeLandedCost(promoOffer(), AU);
    expect(landed.goodsFobMinor).toBe(15_000);
    expect(landed.priceSourceUsed).toBe("verified_coupon");

    const withClub = computeLandedCost(promoOffer(), makeCtx({ includeClubPricing: true }));
    expect(withClub.goodsFobMinor).toBe(12_000);
    expect(withClub.priceSourceUsed).toBe("club_member");

    expect(effectivePriceMinor(promoOffer({ priceCouponVerifiedMinor: null }), false)).toEqual({
      minor: 18_000n,
      source: "discounted",
    });
  });

  test("sticker is kept when no discount fields are present", () => {
    const landed = computeLandedCost(promoOffer({ priceDiscountedMinor: null, priceCouponVerifiedMinor: null, priceClubMinor: null }), AU);
    expect(landed.goodsFobMinor).toBe(20_000);
    expect(landed.priceSourceUsed).toBe("standard");
  });

  test("a club price never beats the sticker unless club pricing is enabled", () => {
    const offer = promoOffer({
      priceDiscountedMinor: null,
      priceCouponVerifiedMinor: null,
      priceClubMinor: 100,
    });
    expect(computeLandedCost(offer, AU).goodsFobMinor).toBe(20_000);
  });

  test("FX converts each component into destination currency before thresholds", () => {
    const fx: FxTable = {
      ratesToUsdPpm: { USD: 1_000_000, AUD: 650_000, GBP: 1_270_000 },
      source: "test",
      fetchedAtEpochSec: 0,
    };
    const offer = makeOffer({
      originCountry: "US",
      currency: "USD",
      priceStandardMinor: 65_000, // $650.00 -> A$1,000.00 exactly
    });
    const landed = computeLandedCost(offer, makeCtx({ fx }));
    expect(landed.goodsFobMinor).toBe(100_000);
    expect(landed.taxRegimeApplied).toBe("AU_IMPORT_LVIG_LE_1000_FOB");
    expect(landed.taxMinor).toBe(10_000);
    expect(landed.landedTotalEstimatedMinor).toBe(110_000);
  });

  test("card FX spread lifts the converted amount and can cross a cliff", () => {
    const fx: FxTable = {
      ratesToUsdPpm: { USD: 1_000_000, AUD: 650_000, GBP: 1_270_000 },
      source: "test",
      fetchedAtEpochSec: 0,
    };
    const offer = makeOffer({
      originCountry: "US",
      currency: "USD",
      priceStandardMinor: 65_000,
    });
    const landed = computeLandedCost(offer, makeCtx({ fx, cardFxSpreadPpm: 20_000 }));
    expect(landed.goodsFobMinor).toBe(102_000); // 100,000 + 2%
    expect(landed.taxRegimeApplied).toBe("AU_IMPORT_N10_GT_1000_FOB");
    expect(landed.customsDutyMinor).toBe(5_100);
    expect(landed.taxMinor).toBe(10_710);
    expect(landed.landedTotalBeforeCarrierFeeMinor).toBe(127_610);
    expect(landed.landedTotalEstimatedMinor).toBe(132_110);
  });

  test("card spread does not apply within one currency", () => {
    const offer = makeOffer({
      originCountry: "NZ",
      currency: "AUD",
      priceStandardMinor: 20_000,
      shippingMinor: 2_500,
      insuranceMinor: 500,
    });
    const landed = computeLandedCost(offer, makeCtx({ cardFxSpreadPpm: 20_000 }));
    expect(landed.landedTotalEstimatedMinor).toBe(25_300);
  });

  test("zero-FX card (spread 0) is the identity on foreign currency", () => {
    const fx: FxTable = {
      ratesToUsdPpm: { USD: 1_000_000, GBP: 1_270_000 },
      source: "test",
      fetchedAtEpochSec: 0,
    };
    const offer = makeOffer({
      originCountry: "GB",
      currency: "GBP",
      priceStandardMinor: 12_700,
    });
    const landed = computeLandedCost(
      offer,
      makeCtx({ destMarket: "US", postalCode: "97205", fx, cardFxSpreadPpm: 0 }),
    );
    expect(landed.currency).toBe("USD");
    // 127.00 GBP at 1.27 USD per GBP, with a zero spread, is 161.29 USD.
    expect(landed.goodsFobMinor).toBe(16_129);
    const withSpread = computeLandedCost(
      offer,
      makeCtx({ destMarket: "US", postalCode: "97205", fx, cardFxSpreadPpm: 20_000 }),
    );
    expect(withSpread.goodsFobMinor).toBe(16_452);
  });

  test("unknown offer currency raises instead of guessing", () => {
    const offer = makeOffer({ currency: "JPY" });
    expect(() => computeLandedCost(offer, AU)).toThrow();
  });

  test("negative or fractional minor units are rejected", () => {
    expect(() => computeLandedCost(makeOffer({ priceStandardMinor: -100 }), AU)).toThrow();
    expect(() => computeLandedCost(makeOffer({ shippingMinor: 10.5 }), AU)).toThrow();
  });

  test("unit landed cost divides by pack count with half-up rounding", () => {
    const offer = makeOffer({ originCountry: "AU", priceStandardMinor: 9_999 });
    const landed = computeLandedCost(offer, AU, { packCount: 2 });
    expect(landed.unitLandedCostMinor).toBe(5_000); // 9,999 / 2 = 4,999.5 -> 5,000
    expect(landed.packCount).toBe(2);
  });

  test("async engine honours injected FX and tax providers", async () => {
    const engine = new LandedCostEngine({
      fxProvider: {
        getFxTable: () => ({
          ratesToUsdPpm: { USD: 1_000_000, AUD: 650_000 },
          source: "injected",
          fetchedAtEpochSec: 0,
        }),
      },
      usZipTaxProvider: {
        getTaxRule: () => ({
          zipPrefix: "941",
          ratePpm: 200_000,
          shippingTaxable: false,
          apparelExemptBelowMinor: null,
          estimated: false,
        }),
      },
    });
    const fxLanded = await engine.calculateLandedCost(
      makeOffer({ originCountry: "US", currency: "USD", priceStandardMinor: 65_000 }),
      makeCtx({ fx: FX_IDENTITY }),
    );
    expect(fxLanded.goodsFobMinor).toBe(100_000);

    const taxLanded = await engine.calculateLandedCost(
      makeOffer({ originCountry: "US", currency: "USD", priceStandardMinor: 10_000 }),
      makeCtx({ destMarket: "US", postalCode: "94107" }),
    );
    expect(taxLanded.taxMinor).toBe(2_000); // injected 20% beats the built-in 8.625%
  });
});

// ---------------------------------------------------------------------------
// Offer ranker (SPEC S4 offerRanker + #6)
// ---------------------------------------------------------------------------

describe("offerRanker", () => {
  const offers: RawVendorOffer[] = [
    makeOffer({ offerId: "a-auth", originCountry: "AU", priceStandardMinor: 30_000 }),
    makeOffer({ offerId: "b-auth", originCountry: "AU", priceStandardMinor: 25_000, title: "Selected Drill" }),
    makeOffer({
      offerId: "c-3p",
      originCountry: "AU",
      sellerTier: "marketplace_3p",
      priceStandardMinor: 20_000,
    }),
    makeOffer({
      offerId: "d-cross",
      originCountry: "NZ",
      sellerTier: "cross_border_grey",
      priceStandardMinor: 20_000,
      shippingMinor: 2_500,
      insuranceMinor: 500,
    }),
    makeOffer({
      offerId: "e-bundle",
      originCountry: "AU",
      title: "Bosch Drill Bundle",
      priceStandardMinor: 1_000,
    }),
    makeOffer({
      offerId: "f-pack",
      originCountry: "AU",
      title: "Aesop Hand Wash 500mL x 2",
      priceStandardMinor: 10_000,
    }),
    makeOffer({
      offerId: "g-refurb",
      originCountry: "AU",
      title: "Refurbished Drill",
      priceStandardMinor: 1_000,
    }),
    makeOffer({
      offerId: "h-voltage",
      originCountry: "US",
      taxCategory: "appliance_mains" satisfies TaxCategory,
      title: "110V Fridge",
      priceStandardMinor: 1_000,
    }),
    makeOffer({
      offerId: "i-restricted",
      originCountry: "AU",
      gtin: gtin14WithCheck("0020638133393"),
      priceStandardMinor: 1_000,
    }),
    makeOffer({
      offerId: "j-oos",
      originCountry: "AU",
      inStock: false,
      priceStandardMinor: 100,
    }),
  ];

  test("partitions into four buckets and sorts by landed then unit cost", () => {
    const ranked = rankOffers(offers, makeRankingCtx());
    expect(ranked.domesticAuthorized.map((r) => r.offer.offerId)).toEqual(["b-auth", "a-auth"]);
    expect(ranked.domestic3p.map((r) => r.offer.offerId)).toEqual(["c-3p"]);
    expect(ranked.crossBorder.map((r) => r.offer.offerId)).toEqual(["d-cross"]);
    expect(ranked.crossBorder[0]?.landed.landedTotalEstimatedMinor).toBe(25_300);
    const quarantinedIds = ranked.quarantined.map((r) => r.offer.offerId).sort();
    expect(quarantinedIds).toEqual(["e-bundle", "f-pack", "g-refurb", "h-voltage", "i-restricted"]);
  });

  test("quarantine reasons are exact per guard", () => {
    const ranked = rankOffers(offers, makeRankingCtx());
    const byId = new Map(ranked.quarantined.map((r) => [r.offer.offerId, r]));
    expect(byId.get("e-bundle")?.quarantineReasons).toEqual(["BUNDLE_EXCLUDED"]);
    expect(byId.get("f-pack")?.quarantineReasons).toEqual(["PACK_COUNT_MISMATCH"]);
    expect(byId.get("f-pack")?.packCount).toBe(2);
    expect(byId.get("g-refurb")?.quarantineReasons).toEqual(["NON_NEW_CONDITION"]);
    expect(byId.get("g-refurb")?.detectedCondition).toBe("refurbished");
    expect(byId.get("h-voltage")?.quarantineReasons).toEqual(["VOLTAGE_MISMATCH"]);
    expect(byId.get("i-restricted")?.quarantineReasons).toEqual(["RESTRICTED_CIRCULATION"]);
    expect(byId.get("e-bundle")?.bucket).toBe("quarantined");
  });

  test("out-of-stock offers appear in no bucket", () => {
    const ranked = rankOffers(offers, makeRankingCtx());
    const all = [
      ...ranked.domesticAuthorized,
      ...ranked.domestic3p,
      ...ranked.crossBorder,
      ...ranked.quarantined,
    ];
    expect(all.some((r) => r.offer.offerId === "j-oos")).toBe(false);
    expect(all).toHaveLength(9);
  });

  test("bundles and non-new are allowed when the context permits", () => {
    const ranked = rankOffers(
      offers,
      makeRankingCtx({ allowBundles: true, allowNonNew: true }),
    );
    expect(ranked.quarantined.map((r) => r.offer.offerId).sort()).toEqual([
      "f-pack",
      "h-voltage",
      "i-restricted",
    ]);
    expect(ranked.domesticAuthorized.map((r) => r.offer.offerId)).toContain("e-bundle");
    expect(ranked.domesticAuthorized.map((r) => r.offer.offerId)).toContain("g-refurb");
  });

  test("target pack count of 2 admits the x2 listing at its unit cost", () => {
    const ranked = rankOffers(offers, makeRankingCtx({ targetPackCount: 2 }));
    const pack = ranked.domesticAuthorized.find((r) => r.offer.offerId === "f-pack");
    expect(pack).toBeDefined();
    expect(pack?.landed.unitLandedCostMinor).toBe(5_000);
    expect(ranked.quarantined.some((r) => r.offer.offerId === "a-auth")).toBe(true);
  });

  test("delta badges: selected, signed against selection, quarantined", () => {
    const ctx = makeRankingCtx({ selectedOfferId: "b-auth" });
    const ranked = rankOffers(offers, ctx);
    const auth = new Map(ranked.domesticAuthorized.map((r) => [r.offer.offerId, r]));
    const selected = auth.get("b-auth");
    const other = auth.get("a-auth");
    const marketplace = ranked.domestic3p[0];
    const bundle = ranked.quarantined.find((r) => r.offer.offerId === "e-bundle");
    expect(selected).toBeDefined();
    expect(other).toBeDefined();
    expect(marketplace).toBeDefined();
    expect(bundle).toBeDefined();
    if (selected && other && marketplace && bundle) {
      expect(deltaBadgeFor(selected, ranked, ctx)).toBe("Selected");
      expect(deltaBadgeFor(other, ranked, ctx)).toBe("+A$50.00");
      expect(deltaBadgeFor(marketplace, ranked, ctx)).toBe("-A$50.00");
      expect(deltaBadgeFor(bundle, ranked, ctx)).toBe("Quarantined");
    }
  });

  test("without a selection, deltas baseline on the cheapest landed total", () => {
    const ctx = makeRankingCtx();
    const ranked = rankOffers(offers, ctx);
    const a = ranked.domesticAuthorized.find((r) => r.offer.offerId === "a-auth");
    const c = ranked.domestic3p[0];
    expect(a).toBeDefined();
    expect(c).toBeDefined();
    if (a && c) {
      // Cheapest overall is c-3p at A$200.00.
      expect(deltaBadgeFor(a, ranked, ctx)).toBe("+A$100.00");
      expect(deltaBadgeFor(c, ranked, ctx)).toBe("A$0.00");
    }
  });

  test("reference GTIN and base MPN coherence quarantines mismatches only", () => {
    const refGtin = gtin14WithCheck("0951234567000");
    const otherGtin = gtin14WithCheck("0951234567001");
    const list: RawVendorOffer[] = [
      makeOffer({ offerId: "same-gtin", gtin: refGtin, mpn: "MYW33LL/A", priceStandardMinor: 10_000 }),
      makeOffer({ offerId: "diff-gtin", gtin: otherGtin, priceStandardMinor: 9_000 }),
      makeOffer({ offerId: "diff-mpn", mpn: "ZZ999AU", priceStandardMinor: 8_000 }),
      makeOffer({ offerId: "no-ids", priceStandardMinor: 7_000 }),
    ];
    const ranked = rankOffers(
      list,
      makeRankingCtx({ referenceGtin14: refGtin, referenceBaseMpn: "MYW33" }),
    );
    expect(ranked.domesticAuthorized.map((r) => r.offer.offerId)).toEqual(["no-ids", "same-gtin"]);
    const reasons = new Map(ranked.quarantined.map((r) => [r.offer.offerId, r.quarantineReasons]));
    expect(reasons.get("diff-gtin")).toEqual(["GTIN14_MISMATCH"]);
    expect(reasons.get("diff-mpn")).toEqual(["BASE_MPN_MISMATCH"]);
  });

  test("toVendorPriceOffers maps buckets in order with badges and totals", () => {
    const ctx = makeRankingCtx({ selectedOfferId: "b-auth" });
    const ranked = rankOffers(offers, ctx);
    const wire = toVendorPriceOffers(ranked, ctx);
    expect(wire[0]?.id).toBe("b-auth");
    expect(wire[0]?.deltaBadge).toBe("Selected");
    expect(wire[0]?.bucket).toBe("domestic_authorized");
    expect(wire[0]?.landedTotalMinor).toBe(25_000);
    expect(wire[0]?.landedTotalDisplay).toBe("A$250.00");
    expect(wire[0]?.isSelected).toBe(true);
    expect(wire[0]?.canonicalCheckoutUrl).toBe("https://vendor.example/item");
    const cross = wire.find((w) => w.id === "d-cross");
    expect(cross?.bucket).toBe("cross_border");
    expect(cross?.taxAndDutyDisplay).toBe("A$23.00"); // LVIG GST only
    expect(cross?.warnings).toContain("CROSS_BORDER_IMPORT:non_domestic_acl_warranty_risk");
    const bundle = wire.find((w) => w.id === "e-bundle");
    expect(bundle?.bucket).toBe("quarantined");
    expect(bundle?.deltaBadge).toBe("Quarantined");
    expect(bundle?.quarantineReasons).toEqual(["BUNDLE_EXCLUDED"]);
    expect(wire.at(-1)?.bucket).toBe("quarantined");
  });

  test("OfferRanker class and rankOffers agree", () => {
    const viaClass = new OfferRanker().rank(offers, makeRankingCtx());
    const viaFn = rankOffers(offers, makeRankingCtx());
    expect(viaClass).toEqual(viaFn);
  });

  test("currency symbols per destination market", () => {
    const gbpOffer = makeOffer({ originCountry: "GB", currency: "GBP", priceStandardMinor: 100 });
    expect(computeLandedCost(gbpOffer, GB).lines[0]?.display).toBe("£1.00");
    const usdOffer = makeOffer({ originCountry: "US", currency: "USD", priceStandardMinor: 100 });
    expect(
      computeLandedCost(usdOffer, makeCtx({ destMarket: "US", postalCode: "97205" })).lines[0]
        ?.display,
    ).toBe("$1.00");
    const dest: CurrencyCode = "AUD";
    expect(formatMinor(100, dest)).toBe("A$1.00");
  });
});
