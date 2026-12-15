const SELLER_TIERS: Record<string, string> = {
  authorized_domestic: "Authorised domestic",
  marketplace_3p: "Marketplace seller",
  cross_border_grey: "Cross-border",
};

const PRICE_SOURCES: Record<string, string> = {
  standard: "Standard price",
  discounted: "Discounted price",
  verified_coupon: "Verified coupon",
  club_member: "Club price",
};

const CHECKOUT_CHANNELS: Record<string, string> = {
  dry_run: "Dry run",
  ucp: "Merchant checkout",
  crossmint: "Crossmint",
  rye: "Rye",
  evervault_passthrough: "Evervault",
};

const QUARANTINE: Record<string, string> = {
  BUNDLE_EXCLUDED: "Bundle excluded",
  PACK_COUNT_MISMATCH: "Pack count does not match",
  NON_NEW_CONDITION: "Not sold as new",
  VOLTAGE_MISMATCH: "Mains voltage does not match your region",
  RESTRICTED_CIRCULATION: "Restricted-circulation barcode",
  GTIN14_MISMATCH: "Barcode does not match the item",
  BASE_MPN_MISMATCH: "Model number does not match",
};

const REGIMES: Record<string, string> = {
  AU_DOMESTIC_GST_INCLUDED: "Australia, GST included",
  AU_IMPORT_LVIG_LE_1000_FOB: "Australian import, at or under A$1,000",
  AU_IMPORT_N10_GT_1000_FOB: "Australian import, over A$1,000",
  UK_DOMESTIC_VAT_INCLUDED: "United Kingdom, VAT included",
  UK_IMPORT_POS_VAT_LE_135: "UK import, at or under £135",
  UK_IMPORT_DUTY_AND_VAT_GT_135: "UK import, over £135",
};

export function sellerTierLabel(value: string): string {
  return SELLER_TIERS[value] ?? titleCase(value);
}

export function priceSourceLabel(value: string): string {
  return PRICE_SOURCES[value] ?? titleCase(value);
}

export function checkoutLabel(value: string): string {
  return CHECKOUT_CHANNELS[value] ?? titleCase(value);
}

export function quarantineLabel(value: string): string {
  return QUARANTINE[value] ?? titleCase(value);
}

export function regimeLabel(value: string): string {
  if (REGIMES[value]) return REGIMES[value];
  if (value.startsWith("US_IMPORT")) return "United States import, plus sales tax";
  if (value.startsWith("US_DOMESTIC")) return "United States sales tax";
  return titleCase(value);
}

export function warningLabel(value: string): string {
  if (value === "AU_3P_MARKETPLACE_SELLER") return "Marketplace seller. Warranty and returns sit with that seller.";
  if (value.startsWith("CROSS_BORDER_IMPORT")) return "Cross-border import. A domestic manufacturer warranty may not apply.";
  if (value.startsWith("US_CROSS_BORDER")) return "Cross-border import. Confirm the tariff before you buy.";
  if (value === "US_TAX_ESTIMATED") return "Sales tax is a national estimate for this postcode.";
  if (value === "VOLTAGE_MISMATCH") return "Mains voltage does not match your region.";
  if (value.includes("PLUG")) return "The plug type differs from your region.";
  if (value.startsWith("UK_IMPORT")) return "UK duty and VAT are billed on this import.";
  return titleCase(value);
}

export function countdownLabel(epochSec: number | null | undefined, nowMs: number): string | null {
  if (epochSec === null || epochSec === undefined) return null;
  const left = Math.ceil(epochSec * 1000 - nowMs);
  if (left <= 0) return null;
  const total = Math.ceil(left / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function countryLabel(countryCode: string): string {
  if (countryCode === "US") return "United States";
  if (countryCode === "GB") return "United Kingdom";
  if (countryCode === "AU") return "Australia";
  return countryCode;
}

export function regionCurrency(countryCode: string): { code: string; symbol: string } {
  if (countryCode === "US") return { code: "USD", symbol: "$" };
  if (countryCode === "GB") return { code: "GBP", symbol: "£" };
  return { code: "AUD", symbol: "A$" };
}

function titleCase(value: string): string {
  return value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
