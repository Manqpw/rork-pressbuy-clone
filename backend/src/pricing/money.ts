import type { CurrencyCode, FxTable } from "../types/contracts";

export class UnknownCurrencyError extends Error {
  readonly code = "unknown_currency";
  readonly currency: string;

  public constructor(currency: string) {
    super(`Unknown currency: ${currency}`);
    this.name = "UnknownCurrencyError";
    this.currency = currency;
  }
}

const PPM_DENOMINATOR = 1_000_000n;
const PPM_HALF = 500_000n;

/**
 * Half-up division of a non-negative numerator by a positive denominator:
 * floor((2 * numerator + denominator) / (2 * denominator)). Exact for odd
 * denominators too, unlike adding a truncated half.
 */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new Error("Denominator must be positive");
  }
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/**
 * Multiply a minor-unit amount by a parts-per-million rate, half-up:
 * `(minor * ratePpm + 500_000n) / 1_000_000n` for non-negative amounts.
 * Negative amounts round half-up in magnitude (symmetric), never via floats.
 */
export function mulPpmHalfUp(minor: bigint, ratePpm: bigint): bigint {
  const product = minor * ratePpm;
  if (product >= 0n) {
    return (product + PPM_HALF) / PPM_DENOMINATOR;
  }
  return -((-product + PPM_HALF) / PPM_DENOMINATOR);
}

export function toSafeNumber(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError(`Value ${v.toString()} is outside the safe integer range`);
  }
  return Number(v);
}

const CURRENCY_SYMBOLS: Readonly<Record<CurrencyCode, string>> = {
  AUD: "A$",
  GBP: "£",
  USD: "$",
};

export function formatMinor(minor: number | bigint, currency: CurrencyCode): string {
  const value = typeof minor === "bigint" ? minor : BigInt(Math.trunc(minor));
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const major = absolute / 100n;
  const minorPart = absolute % 100n;
  const majorText = major.toString();
  let grouped = "";
  for (let i = 0; i < majorText.length; i += 1) {
    const remaining = majorText.length - i;
    grouped += majorText[i] ?? "";
    if (remaining > 1 && remaining % 3 === 1) {
      grouped += ",";
    }
  }
  const minorText = minorPart.toString().padStart(2, "0");
  return `${negative ? "-" : ""}${CURRENCY_SYMBOLS[currency]}${grouped}.${minorText}`;
}

function rateToUsdPpm(currency: string, fx: FxTable): bigint {
  const normalized = currency.toUpperCase();
  if (normalized === "USD") {
    const usd = fx.ratesToUsdPpm["USD"];
    return usd === undefined ? 1_000_000n : BigInt(Math.trunc(usd));
  }
  const rate = fx.ratesToUsdPpm[normalized] ?? fx.ratesToUsdPpm[currency];
  if (rate === undefined) {
    throw new UnknownCurrencyError(currency);
  }
  return BigInt(Math.trunc(rate));
}

/**
 * Convert a minor-unit amount between currencies through USD using
 * `ratesToUsdPpm`, in exact BigInt with half-up rounding. The card FX spread
 * is applied (as an added cost, via `mulPpmHalfUp`) only when the currencies
 * differ. Throws `UnknownCurrencyError` for a currency absent from the table.
 */
export function convertMinor(
  amountMinor: bigint,
  fromCurrency: string,
  toCurrency: CurrencyCode,
  fx: FxTable,
  cardFxSpreadPpm: bigint,
): bigint {
  const from = fromCurrency.toUpperCase();
  const to = toCurrency.toUpperCase();
  if (from === to) {
    return amountMinor;
  }
  const fromRate = rateToUsdPpm(from, fx);
  const toRate = rateToUsdPpm(to, fx);
  if (fromRate <= 0n || toRate <= 0n) {
    throw new UnknownCurrencyError(fromRate <= 0n ? from : to);
  }
  const numerator = amountMinor * fromRate;
  const converted =
    numerator >= 0n
      ? divRoundHalfUp(numerator, toRate)
      : -divRoundHalfUp(-numerator, toRate);
  if (cardFxSpreadPpm === 0n) {
    return converted;
  }
  return converted + mulPpmHalfUp(converted, cardFxSpreadPpm);
}
