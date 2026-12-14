// Copied field-for-field from backend/src/types/contracts.ts (pay-site relevant types).

export type Market = "US" | "GB" | "AU";
export type CurrencyCode = "USD" | "GBP" | "AUD";

export const MARKET_CURRENCY: Readonly<Record<Market, CurrencyCode>> = {
  US: "USD",
  GB: "GBP",
  AU: "AUD",
};

export interface ShoppingProfile {
  userId: string;
  countryCode: Market;
  currencyCode: CurrencyCode;
  postalCode: string;
  autoBuyUndoMaxMinor: number;
  instantConfirmMaxMinor: number;
  undoWindowSeconds: number;
  includeClubPricing: boolean;
  cardFxSpreadPpm: number;
  maskedPaymentSummary: string;
  shippingSummary: string;
  defaultSizes: Record<string, string>;
  hasBuyerProfile: boolean;
  hasFallbackStreetProfile: boolean;
  hasBrowserProfile: boolean;
  hasOrderIntent: boolean;
  hasZeroFxOrderIntent: boolean;
  aiConsentAtEpochSec: number | null;
  dryRunCheckout: boolean;
}

export type ShoppingProfilePatch = Partial<
  Pick<
    ShoppingProfile,
    | "countryCode"
    | "postalCode"
    | "autoBuyUndoMaxMinor"
    | "instantConfirmMaxMinor"
    | "includeClubPricing"
    | "maskedPaymentSummary"
    | "shippingSummary"
    | "defaultSizes"
    | "dryRunCheckout"
  >
> & {
  aiConsent?: boolean;
  buyerProfileId?: string | null;
  fallbackStreetBuyerProfileId?: string | null;
  browserProfileId?: string | null;
  activeOrderIntentId?: string | null;
  zeroFxOrderIntentId?: string | null;
};

export interface ApiErrorBody {
  error: string;
  code: string;
}

export interface PayStatusResponse {
  crossmintConfigured: boolean;
  profile: ShoppingProfile;
}

export interface PayBuyerProfileRequest {
  kind: "locker" | "street";
  fullName: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  region: string;
  postalCode: string;
  countryCode: Market;
}

export interface PayOrderIntentRequest {
  kind: "domestic" | "zero_fx";
  paymentMethodId: string;
  cardBrand: string;
  cardLast4: string;
  maxAmountMinor: number;
  currency: CurrencyCode;
}
