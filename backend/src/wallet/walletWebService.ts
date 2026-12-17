import { WALLET_ORDER_TYPE_ID } from "../types/contracts.js";
import { verifyAppleOrderAuthorization, type WalletOrderInput, type WalletOrderSigner } from "./walletOrderSigner.js";

/** One order as the store returns it to the Wallet web service. Money is integer minor units. */
export interface WalletOrderRecord {
  readonly orderId: string;
  readonly orderTypeIdentifier: string;
  readonly authenticationToken: string;
  readonly status: string;
  readonly merchantName: string;
  readonly title: string;
  readonly lineItems: WalletOrderInput["lineItems"];
  readonly currencyCode: string;
  readonly landedTotalMinor: number | null;
  readonly paymentSummary: string | null;
  readonly shippingSummary: string | null;
  readonly carrierName: string | null;
  readonly trackingNumber: string | null;
  readonly estimatedDelivery: string | null;
  readonly orderConfirmationNumber: string | null;
  readonly lastModifiedEpochSec: number;
  readonly itemJpeg?: Uint8Array | null;
}

export interface WalletDeviceRegistration {
  readonly deviceLibraryIdentifier: string;
  readonly orderTypeIdentifier: string;
  readonly orderId: string;
  readonly pushToken: string;
}

/** Narrow store port for the Wallet web-service logic; the SQL store implements it. */
export interface WalletOrderStore {
  getOrder(orderId: string): Promise<WalletOrderRecord | null>;
  registerDevice(registration: WalletDeviceRegistration): Promise<"created" | "exists">;
  unregisterDevice(deviceLibraryIdentifier: string, orderTypeIdentifier: string, orderId: string): Promise<boolean>;
  listOrdersModifiedSince(deviceLibraryIdentifier: string, orderTypeIdentifier: string, sinceEpochSec: number): Promise<readonly WalletOrderRecord[]>;
  listDeviceOrderIds(deviceLibraryIdentifier: string, orderTypeIdentifier: string): Promise<readonly string[]>;
  getOrderById(orderId: string): Promise<WalletOrderRecord | null>;
  appendLog(line: string, orderId: string | null, deviceLibraryIdentifier: string | null): Promise<void>;
}

export type WalletServiceResult<T> =
  | ({ readonly kind: "ok" } & T)
  | { readonly kind: "unauthorized" }
  | { readonly kind: "not_found" }
  | { readonly kind: "signing_not_configured" };

export interface RegisterDeviceParams {
  readonly deviceLibraryIdentifier: string;
  readonly orderTypeIdentifier: string;
  readonly orderId: string;
  readonly pushToken: string | null;
  readonly authorizationHeader: string | null | undefined;
}

export async function registerWalletDevice(
  store: WalletOrderStore,
  params: RegisterDeviceParams,
): Promise<WalletServiceResult<{ readonly created: boolean }>> {
  if (params.orderTypeIdentifier !== WALLET_ORDER_TYPE_ID) return { kind: "not_found" };
  const order = await store.getOrder(params.orderId);
  if (order === null) return { kind: "not_found" };
  if (!verifyAppleOrderAuthorization(params.authorizationHeader, order.authenticationToken)) return { kind: "unauthorized" };
  if (!params.pushToken) return { kind: "unauthorized" };
  const outcome = await store.registerDevice({
    deviceLibraryIdentifier: params.deviceLibraryIdentifier,
    orderTypeIdentifier: params.orderTypeIdentifier,
    orderId: params.orderId,
    pushToken: params.pushToken,
  });
  return { kind: "ok", created: outcome === "created" };
}

export async function unregisterWalletDevice(
  store: WalletOrderStore,
  params: Omit<RegisterDeviceParams, "pushToken">,
): Promise<WalletServiceResult<{ readonly removed: boolean }>> {
  if (params.orderTypeIdentifier !== WALLET_ORDER_TYPE_ID) return { kind: "not_found" };
  const order = await store.getOrder(params.orderId);
  if (order === null) return { kind: "not_found" };
  if (!verifyAppleOrderAuthorization(params.authorizationHeader, order.authenticationToken)) return { kind: "unauthorized" };
  const removed = await store.unregisterDevice(params.deviceLibraryIdentifier, params.orderTypeIdentifier, params.orderId);
  return { kind: "ok", removed };
}

export interface ListUpdatedOrdersParams {
  readonly deviceLibraryIdentifier: string;
  readonly orderTypeIdentifier: string;
  /** Epoch seconds (number or numeric string) or ISO-8601; null/undefined lists every registered order. */
  readonly ordersModifiedSince?: string | number | null;
  readonly authorizationHeader: string | null | undefined;
}

export function parseOrdersModifiedSince(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  const trimmed = String(value).trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? 0 : Math.floor(parsed / 1000);
}

export async function listUpdatedWalletOrders(
  store: WalletOrderStore,
  params: ListUpdatedOrdersParams,
): Promise<WalletServiceResult<{ readonly serialNumbers: readonly string[]; readonly lastModified: string }>> {
  if (params.orderTypeIdentifier !== WALLET_ORDER_TYPE_ID) return { kind: "not_found" };
  const since = parseOrdersModifiedSince(params.ordersModifiedSince);
  const updated = await store.listOrdersModifiedSince(params.deviceLibraryIdentifier, params.orderTypeIdentifier, since);
  const orderIds = await store.listDeviceOrderIds(params.deviceLibraryIdentifier, params.orderTypeIdentifier);
  // Authenticate against any one registered order token presented by Apple Wallet.
  // Apple sends the per-order token, so when the device has orders we verify against
  // the first token that matches; a mismatch on every registered order is rejected.
  let authenticated = orderIds.length === 0;
  for (const orderId of orderIds) {
    const order = await store.getOrderById(orderId);
    if (order !== null && verifyAppleOrderAuthorization(params.authorizationHeader, order.authenticationToken)) {
      authenticated = true;
      break;
    }
  }
  if (!authenticated) return { kind: "unauthorized" };
  const serialNumbers = updated.map((o) => o.orderId);
  const maxModified = updated.reduce((max, o) => Math.max(max, o.lastModifiedEpochSec), 0);
  return { kind: "ok", serialNumbers, lastModified: new Date(maxModified * 1000).toISOString() };
}

export interface FetchWalletOrderParams {
  readonly orderTypeIdentifier: string;
  readonly orderId: string;
  readonly authorizationHeader: string | null | undefined;
  readonly webServiceURL: string;
}

export async function fetchWalletOrder(
  store: WalletOrderStore,
  signer: WalletOrderSigner,
  params: FetchWalletOrderParams,
): Promise<WalletServiceResult<{ readonly archive: Uint8Array; readonly orderTypeIdentifier: string }>> {
  if (params.orderTypeIdentifier !== WALLET_ORDER_TYPE_ID) return { kind: "not_found" };
  const order = await store.getOrder(params.orderId);
  if (order === null) return { kind: "not_found" };
  if (!verifyAppleOrderAuthorization(params.authorizationHeader, order.authenticationToken)) return { kind: "unauthorized" };
  const input: WalletOrderInput = {
    runID: order.orderId,
    webServiceURL: params.webServiceURL,
    authenticationToken: order.authenticationToken,
    status: order.status,
    merchantName: order.merchantName,
    title: order.title,
    lineItems: order.lineItems ?? [],
    currencyCode: order.currencyCode,
    ...(order.landedTotalMinor !== null ? { landedTotalMinor: order.landedTotalMinor } : {}),
    paymentSummary: order.paymentSummary ?? undefined,
    shippingSummary: order.shippingSummary ?? undefined,
    carrierName: order.carrierName,
    trackingNumber: order.trackingNumber,
    estimatedDelivery: order.estimatedDelivery,
    orderConfirmationNumber: order.orderConfirmationNumber ?? undefined,
    updatedAtEpochSec: order.lastModifiedEpochSec,
    itemJpeg: order.itemJpeg ?? null,
  };
  const built = await signer.tryBuildSignedArchive(input);
  if (built.kind === "signing_not_configured") return { kind: "signing_not_configured" };
  return { kind: "ok", archive: built.archive, orderTypeIdentifier: order.orderTypeIdentifier };
}

export async function recordWalletLog(
  store: WalletOrderStore,
  params: { readonly line: string; readonly orderId?: string | null; readonly deviceLibraryIdentifier?: string | null },
): Promise<void> {
  await store.appendLog(params.line, params.orderId ?? null, params.deviceLibraryIdentifier ?? null);
}
