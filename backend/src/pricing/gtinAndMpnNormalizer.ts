import type { Market, TaxCategory } from "../types/contracts";

export interface NormalizedGtin {
  readonly gtin14: string;
  readonly isRestrictedCirculation: boolean;
}

export interface NormalizedMpn {
  readonly baseModel: string;
  readonly regionCode: string | null;
  readonly colorCode: string | null;
}

function verifyMod10(gtin14: string): boolean {
  if (!/^\d{14}$/.test(gtin14)) {
    return false;
  }
  let total = 0;
  for (let idx = 0; idx < 13; idx += 1) {
    const digit = gtin14[idx];
    if (digit === undefined) {
      return false;
    }
    total += Number(digit) * (idx % 2 === 0 ? 3 : 1);
  }
  const expectedCheck = (10 - (total % 10)) % 10;
  return expectedCheck === Number(gtin14[13]);
}

export function normalizeGtin(
  input: string | null | undefined,
): NormalizedGtin | null {
  if (input === null || input === undefined) {
    return null;
  }
  const digits = input.replace(/[^0-9]/g, "");
  if (digits.length !== 8 && digits.length !== 12 && digits.length !== 13 && digits.length !== 14) {
    return null;
  }
  const gtin14 = digits.padStart(14, "0");
  if (!verifyMod10(gtin14)) {
    return null;
  }
  const prefix = gtin14.slice(1, 3);
  const isRestrictedCirculation =
    prefix === "02" || prefix === "04" || (prefix >= "20" && prefix <= "29");
  return { gtin14, isRestrictedCirculation };
}

const APPLE_REGION_RE =
  /^(?<base>[A-Z0-9]{4,}?)(?<suffix>LL\/A|B\/A|X\/A|ZP\/A|J\/A|C\/A|D\/A|F\/A)$/;
const SLASH_COLOR_RE = /^(?<base>[A-Z0-9-]{4,})\/(?<color>[A-Z]{1,3})$/;
const TRAILING_REGION_RE =
  /^(?<base>[A-Z0-9]{4,}?)(?<region>AU|NZ|UK|GB|US|NA|EU|CA|JP)$/;

const APPLE_SUFFIX_REGIONS: Readonly<Record<string, string>> = {
  "LL/A": "US",
  "B/A": "GB",
  "X/A": "AU",
  "ZP/A": "APAC",
  "J/A": "JP",
  "C/A": "CA",
  "D/A": "DE",
  "F/A": "FR",
};

export function normalizeMpn(
  input: string | null | undefined,
): NormalizedMpn | null {
  if (input === null || input === undefined) {
    return null;
  }
  const cleaned = input.trim().toUpperCase().replace(/\s+/g, "");
  if (cleaned.length === 0) {
    return null;
  }

  const apple = APPLE_REGION_RE.exec(cleaned);
  const appleBase = apple?.groups?.["base"];
  const appleSuffix = apple?.groups?.["suffix"];
  if (appleBase !== undefined && appleSuffix !== undefined) {
    return {
      baseModel: appleBase,
      regionCode: APPLE_SUFFIX_REGIONS[appleSuffix] ?? null,
      colorCode: null,
    };
  }

  let working = cleaned;
  let colorCode: string | null = null;
  const slash = SLASH_COLOR_RE.exec(working);
  const slashBase = slash?.groups?.["base"];
  const slashColor = slash?.groups?.["color"];
  if (slashBase !== undefined && slashColor !== undefined) {
    working = slashBase.replace(/[^A-Z0-9]/g, "");
    colorCode = slashColor;
  } else {
    working = cleaned.replace(/[^A-Z0-9]/g, "");
  }

  if (working.length === 0) {
    return null;
  }

  const trailing = TRAILING_REGION_RE.exec(working);
  const trailingBase = trailing?.groups?.["base"];
  const trailingRegion = trailing?.groups?.["region"];
  if (trailingBase !== undefined && trailingRegion !== undefined) {
    return {
      baseModel: trailingBase,
      regionCode: trailingRegion === "UK" ? "GB" : trailingRegion,
      colorCode,
    };
  }

  return { baseModel: working, regionCode: null, colorCode };
}

const VOLTAGE_110V = new Set<string>(["US", "CA", "JP", "TW", "MX"]);
const VOLTAGE_230V = new Set<string>([
  "AU",
  "NZ",
  "GB",
  "IE",
  "DE",
  "FR",
  "IT",
  "ES",
  "NL",
  "SG",
  "HK",
]);

function normalizeCountry(country: string): string {
  const upper = country.trim().toUpperCase();
  return upper === "UK" ? "GB" : upper;
}

export function electricalWarnings(
  originCountry: string,
  destMarket: Market | string,
  taxCategory: TaxCategory,
): string[] {
  if (taxCategory !== "appliance_mains") {
    return [];
  }
  const origin = normalizeCountry(originCountry);
  const dest = normalizeCountry(destMarket);
  if (origin === dest) {
    return [];
  }
  const mismatch =
    (VOLTAGE_110V.has(origin) && VOLTAGE_230V.has(dest)) ||
    (VOLTAGE_230V.has(origin) && VOLTAGE_110V.has(dest));
  if (mismatch) {
    return ["VOLTAGE_MISMATCH"];
  }
  const sameKnownVoltage =
    (VOLTAGE_110V.has(origin) && VOLTAGE_110V.has(dest)) ||
    (VOLTAGE_230V.has(origin) && VOLTAGE_230V.has(dest));
  if (sameKnownVoltage) {
    return ["PLUG_TYPE_DIFFERENCE"];
  }
  // Origin outside the listed voltage sets: the voltage class cannot be
  // proven equal, so only the plug-difference warning is emitted.
  return ["PLUG_TYPE_DIFFERENCE"];
}
