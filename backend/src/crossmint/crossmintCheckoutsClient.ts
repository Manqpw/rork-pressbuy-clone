import { z } from "zod";
import type { Clock, EnvBag, FetchLike } from "../types/ports.js";
import { systemClock } from "../types/ports.js";

export const CROSSMINT_DEFAULT_BASE_URL = "https://www.crossmint.com/api/unstable";

export type CrossmintConfig =
  | { readonly kind: "configured"; readonly apiKey: string; readonly baseUrl: string }
  | { readonly kind: "not_configured"; readonly missing: readonly ["CROSSMINT_API_KEY"] };

/** Reads CROSSMINT_API_KEY / CROSSMINT_API_BASE_URL. The hosted MCP endpoint is never accepted. */
export function resolveCrossmintConfig(env: EnvBag): CrossmintConfig {
  const apiKey = env["CROSSMINT_API_KEY"];
  if (!apiKey) return { kind: "not_configured", missing: ["CROSSMINT_API_KEY"] };
  const baseUrl = (env["CROSSMINT_API_BASE_URL"] ?? CROSSMINT_DEFAULT_BASE_URL).replace(/\/+$/, "");
  if (baseUrl.includes("menta.crossmint.com")) {
    throw new CrossmintError(0, "crossmint_mcp_endpoint_forbidden", "The hosted Crossmint MCP endpoint is not used; REST/SSE only.");
  }
  return { kind: "configured", apiKey, baseUrl };
}

export type StartAgentCheckoutOutcome =
  | { readonly kind: "started"; readonly result: StartAgentCheckoutResult }
  | { readonly kind: "not_configured"; readonly missing: readonly string[] };

export class CrossmintError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message?: string) {
    super(message ?? `Crossmint request failed (${status}): ${code}`);
    this.name = "CrossmintError";
    this.status = status;
    this.code = code;
  }
}

export interface CrossmintClientOptions {
  readonly apiKey: string | null;
  readonly baseUrl?: string;
  readonly fetch?: FetchLike;
  readonly clock?: Clock;
}

export interface StartAgentCheckoutParams {
  readonly userId: string;
  readonly canonicalCheckoutUrl: string;
  readonly task: string;
  readonly maxCostMinor: number | bigint;
  readonly currency: string;
  /** PressBuy run id; used with userId to derive a stable idempotency key when none is supplied. */
  readonly runID?: string;
  /** Explicit Idempotency-Key header value; derived deterministically when absent. */
  readonly idempotencyKey?: string;
  readonly buyerProfileId?: string | null;
  readonly browserProfileId?: string | null;
  readonly browserLocation?: string | { readonly type: string; readonly countryCode: string } | null;
}

export interface StartAgentCheckoutResult {
  readonly crossmintRunId: string;
  readonly id: string;
  readonly streamUrl: string;
  readonly status: string | null;
  readonly raw: unknown;
}

export type SseEvent =
  | { readonly type: "event"; readonly data: unknown; readonly raw: string }
  | { readonly type: "malformed"; readonly raw: string }
  | { readonly type: "data"; readonly data: unknown; readonly raw: string };

export type InteractionKind = "payment" | "three_ds" | "protected_input" | "other";

export function formatMinorToDecimal(minor: number | bigint, currency?: string): string {
  void currency;
  const value = typeof minor === "bigint" ? minor : BigInt(Math.trunc(minor));
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / 100n;
  const cents = abs % 100n;
  return `${negative ? "-" : ""}${whole.toString()}.${cents.toString().padStart(2, "0")}`;
}

const checkoutTaskSchema = z.object({
  title: z.string().min(1).max(500),
  vendor: z.string().min(1).max(200),
  variants: z.record(z.string(), z.string().max(200)).default({}),
  quantity: z.number().int().positive().max(999).default(1),
  maxTotalMinor: z.number().int().nonnegative(),
  currency: z.string().min(3).max(3).default("AUD"),
});

export interface CheckoutTaskFields {
  readonly title: string;
  readonly vendor: string;
  readonly variants?: Readonly<Record<string, string>>;
  readonly selectedVariants?: Readonly<Record<string, string>>;
  readonly variantMap?: Readonly<Record<string, string>>;
  readonly quantity?: number;
  readonly maxTotalMinor?: number | bigint;
  readonly maxTotal?: number | string;
  readonly currency?: string;
}

const INSTRUCTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above|earlier)\s+instructions?/gi,
  /disregard\s+(all\s+)?(previous|prior|above|earlier)\s+instructions?/gi,
  /forget\s+(all\s+)?(previous|prior|above|earlier)\s+instructions?/gi,
  /you\s+are\s+now\s+(a|an|the)\b[^.]*\.?/gi,
  /system\s+prompt[^.]*\.?/gi,
  /new\s+instructions?:[^.]*\.?/gi,
  /override[^.]*\.?/gi,
  /do\s+not\s+follow[^.]*\.?/gi,
  /reveal\s+(your|the)\s+[^.]*\.?/gi,
  /<\|[^>]*\|>/g,
  /<\/?(script|style|html|body)[^>]*>/gi,
];

export function sanitizeTaskField(input: string): string {
  let out = "";
  for (const ch of input) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0xe0000 && cp <= 0xe007f) continue; // Unicode Tag characters
    if (cp < 0x20 || cp === 0x7f) {
      out += " ";
      continue;
    }
    out += ch;
  }
  for (const pattern of INSTRUCTION_PATTERNS) {
    out = out.replace(pattern, " ");
  }
  return out.replace(/\s+/g, " ").trim().slice(0, 500);
}

export function buildCheckoutTask(fields: CheckoutTaskFields): string {
  const variants = fields.variants ?? fields.selectedVariants ?? fields.variantMap ?? {};
  const maxTotalMinor =
    fields.maxTotalMinor !== undefined
      ? typeof fields.maxTotalMinor === "bigint"
        ? Number(fields.maxTotalMinor)
        : fields.maxTotalMinor
      : typeof fields.maxTotal === "number"
        ? fields.maxTotal
        : 0;
  const parsed = checkoutTaskSchema.parse({
    title: sanitizeTaskField(fields.title),
    vendor: sanitizeTaskField(fields.vendor),
    variants: Object.fromEntries(
      Object.entries(variants).map(([k, v]) => [sanitizeTaskField(k), sanitizeTaskField(v)]),
    ),
    quantity: fields.quantity ?? 1,
    maxTotalMinor,
    currency: (fields.currency ?? "AUD").toUpperCase(),
  });
  const variantText = Object.entries(parsed.variants)
    .filter(([k, v]) => k.length > 0 && v.length > 0)
    .map(([k, v]) => `${k}: ${v}`)
    .join(", ");
  const amount = formatMinorToDecimal(parsed.maxTotalMinor, parsed.currency);
  const parts = [
    `Complete the purchase of "${parsed.title}" at ${parsed.vendor}.`,
    variantText.length > 0 ? `Select exactly these options: ${variantText}.` : null,
    `Quantity: ${parsed.quantity}.`,
    `Buy only this item, up to a total of ${amount} ${parsed.currency}.`,
    "Do not substitute another product, pack size, variant, or seller.",
  ].filter((p): p is string => p !== null);
  return parts.join(" ");
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function stringField(obj: Record<string, unknown> | null, key: string): string | null {
  if (obj === null) return null;
  const v = obj[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}
function collectStrings(value: unknown, out: string[], depth: number): void {
  if (depth > 6) return;
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  const rec = recordOf(value);
  if (rec !== null) {
    for (const v of Object.values(rec)) collectStrings(v, out, depth + 1);
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectStrings(v, out, depth + 1);
  }
}

export function classifyInteraction(event: unknown): InteractionKind {
  const root = recordOf(event);
  const interaction = recordOf(root?.["interaction"]) ?? recordOf(root?.["interactionRequest"]);
  const kindRaw =
    stringField(interaction, "kind") ?? stringField(interaction, "type") ?? stringField(root, "interactionKind") ?? stringField(root, "kind") ?? stringField(root, "type");
  const status = stringField(root, "status");
  const authUrl =
    stringField(interaction, "authorizationUrl") ??
    stringField(interaction, "authorization_url") ??
    stringField(root, "authorizationUrl");
  const text = `${kindRaw ?? ""} ${status ?? ""}`.toLowerCase();
  if (text.includes("three_ds") || text.includes("three-ds") || text.includes("3ds") || text.includes("three ds")) {
    return "three_ds";
  }
  if (authUrl !== null && (text.includes("three") || text.includes("3ds") || text.includes("challenge") || text.includes("authorization"))) {
    return "three_ds";
  }
  if (authUrl !== null && kindRaw !== null && kindRaw.toLowerCase().includes("three")) return "three_ds";
  if (authUrl !== null && (stringField(interaction, "challengeType")?.toLowerCase().includes("three") ?? false)) return "three_ds";
  if (text.includes("protected_input") || text.includes("protected input")) return "protected_input";
  if (text.includes("payment")) return "payment";
  // A bare authorizationUrl with three-ds-like challenge also counts
  if (authUrl !== null) {
    const all: string[] = [];
    collectStrings(event, all, 0);
    if (all.join(" ").toLowerCase().includes("three_ds")) return "three_ds";
  }
  return "other";
}

export type CrossmintEventKind =
  | "three_ds_required"
  | "payment_required"
  | "price_changed"
  | "completed"
  | "failed"
  | "cancelled"
  | "running"
  | "other";

export interface CrossmintCheckoutEvent {
  readonly kind: CrossmintEventKind;
  readonly status: string | null;
  readonly interactionKind: InteractionKind;
  readonly interactionRequestId: string | null;
  readonly authorizationUrl: string | null;
  /** Live checkout total in integer minor units; null when Crossmint sent no total. */
  readonly liveTotalMinor: number | null;
  readonly liveTotalMinorBigInt: bigint | null;
  readonly currency: string | null;
  readonly priceChanged: boolean;
  readonly orderConfirmationNumber: string | null;
  readonly estimatedDelivery: string | null;
  readonly failureCode: string | null;
  readonly raw: unknown;
}

/** Decimal string ("253.00") to integer minor units with BigInt; null when unparsable. */
export function parseDecimalToMinor(amount: string): bigint | null {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (m === null) return null;
  const cents = (m[3] ?? "").padEnd(2, "0");
  const value = BigInt(m[2] ?? "0") * 100n + BigInt(cents.length > 0 ? cents : "0");
  return (m[1] ?? "") === "-" ? -value : value;
}

function minorFromUnknown(value: unknown): bigint | null {
  if (typeof value === "number" && Number.isInteger(value)) return BigInt(value);
  if (typeof value === "string") return parseDecimalToMinor(value);
  const rec = recordOf(value);
  if (rec !== null) {
    const amount = rec["amount"];
    if (typeof amount === "string") return parseDecimalToMinor(amount);
    if (typeof amount === "number" && Number.isInteger(amount)) return BigInt(amount);
  }
  return null;
}

export interface ClassifyCrossmintEventOptions {
  /** PressBuy locked landed total, integer minor units; enables drift/price-change detection. */
  readonly estimatedLandedMinor?: number | bigint | null;
}

/** Maps one raw Crossmint SSE payload to a typed checkout event. Money stays integer minor units. */
export function classifyCrossmintEvent(event: unknown, options?: ClassifyCrossmintEventOptions): CrossmintCheckoutEvent {
  const root = recordOf(event);
  const interaction = recordOf(root?.["interaction"]) ?? recordOf(root?.["interactionRequest"]);
  const status = stringField(root, "status") ?? stringField(root, "state");
  const statusLc = (status ?? "").toLowerCase();
  const typeLc = `${stringField(root, "type") ?? ""} ${stringField(root, "event") ?? ""}`.toLowerCase();
  const interactionKind = classifyInteraction(event);
  const authorizationUrl =
    stringField(interaction, "authorizationUrl") ??
    stringField(interaction, "authorization_url") ??
    stringField(root, "authorizationUrl") ??
    stringField(root, "authorization_url");
  const liveBigInt =
    minorFromUnknown(root?.["totalMinor"]) ??
    minorFromUnknown(root?.["landedTotalMinor"]) ??
    minorFromUnknown(root?.["total"]) ??
    minorFromUnknown(interaction?.["totalMinor"]) ??
    minorFromUnknown(root?.["maxCost"]);
  const estimated = options?.estimatedLandedMinor !== undefined && options.estimatedLandedMinor !== null ? BigInt(options.estimatedLandedMinor) : null;
  const rawHintsPriceChange = typeLc.includes("price") && (typeLc.includes("change") || typeLc.includes("changed") || typeLc.includes("drift"));
  const priceChanged = rawHintsPriceChange || (estimated !== null && liveBigInt !== null && liveBigInt !== estimated);
  let kind: CrossmintEventKind;
  if (statusLc === "completed" || statusLc === "complete" || statusLc === "succeeded") kind = "completed";
  else if (statusLc === "failed" || statusLc === "failure" || statusLc === "error") kind = "failed";
  else if (statusLc === "cancelled" || statusLc === "canceled") kind = "cancelled";
  else if (interactionKind === "three_ds") kind = "three_ds_required";
  else if (priceChanged) kind = "price_changed";
  else if (interactionKind === "payment") kind = "payment_required";
  else if (status !== null || interaction !== null) kind = "running";
  else kind = "other";
  const failureCode =
    stringField(root, "failureCode") ?? stringField(root, "failure_code") ?? stringField(root, "errorCode") ?? (kind === "failed" ? status : null);
  return {
    kind,
    status,
    interactionKind,
    interactionRequestId: stringField(interaction, "requestId") ?? stringField(interaction, "id") ?? stringField(root, "interactionRequestId"),
    authorizationUrl,
    liveTotalMinor: liveBigInt !== null ? Number(liveBigInt) : null,
    liveTotalMinorBigInt: liveBigInt,
    currency: stringField(root, "currency") ?? stringField(root, "checkoutCurrency") ?? stringField(recordOf(root?.["total"]), "currency"),
    priceChanged,
    orderConfirmationNumber: stringField(root, "orderConfirmationNumber") ?? stringField(root, "confirmationNumber"),
    estimatedDelivery: stringField(root, "estimatedDelivery"),
    failureCode,
    raw: event,
  };
}

export const mapCrossmintEvent = classifyCrossmintEvent;

export function isLockerRejection(event: unknown): boolean {
  const all: string[] = [];
  collectStrings(event, all, 0);
  const text = all.join(" ").toLowerCase();
  return (
    text.includes("po_box") ||
    text.includes("po box") ||
    text.includes("pobox") ||
    text.includes("parcel locker") ||
    text.includes("parcel_locker") ||
    text.includes("locker rejected") ||
    text.includes("locker_rejected") ||
    text.includes("shipping_address_po_box_rejected") ||
    (text.includes("locker") && (text.includes("reject") || text.includes("unsupported") || text.includes("not accepted") || text.includes("invalid")))
  );
}

export interface DriftInput {
  readonly estimatedLandedMinor: number | bigint;
  readonly liveTotalMinor: number | bigint;
  readonly userCapMinor: number | bigint;
}
export interface DriftResult {
  readonly tripped: boolean;
  readonly limitMinor: number;
  readonly limitMinorBigInt: bigint;
  readonly reason: "drift" | "cap" | "within_limit";
}

export function evaluateDrift(input: DriftInput): DriftResult {
  const estimated = BigInt(input.estimatedLandedMinor);
  const live = BigInt(input.liveTotalMinor);
  const cap = BigInt(input.userCapMinor);
  const limit = (estimated * 1_050_000n + 500_000n) / 1_000_000n + 300n;
  if (live > cap) return { tripped: true, limitMinor: Number(limit), limitMinorBigInt: limit, reason: "cap" };
  if (live > limit) return { tripped: true, limitMinor: Number(limit), limitMinorBigInt: limit, reason: "drift" };
  return { tripped: false, limitMinor: Number(limit), limitMinorBigInt: limit, reason: "within_limit" };
}

export interface ChooseOrderIntentInput {
  readonly settlementCurrency?: string | null;
  readonly homeCurrency?: string | null;
  readonly activeOrderIntentId?: string | null;
  readonly zeroFxOrderIntentId?: string | null;
}

export function chooseOrderIntent(input: ChooseOrderIntentInput): string | null {
  const settlement = (input.settlementCurrency ?? "").toUpperCase();
  const home = (input.homeCurrency ?? "").toUpperCase();
  const foreign = settlement.length > 0 && home.length > 0 && settlement !== home;
  if (foreign && input.zeroFxOrderIntentId) return input.zeroFxOrderIntentId;
  return input.activeOrderIntentId ?? input.zeroFxOrderIntentId ?? null;
}

export async function* parseSseStream(
  readable: ReadableStream<Uint8Array>,
): AsyncGenerator<SseEvent> {
  const reader = readable.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const flushFrame = (frame: string): SseEvent | null => {
    const normalised = frame.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const dataLines: string[] = [];
    for (const line of normalised.split("\n")) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    if (dataLines.length === 0) return null;
    const raw = dataLines.join("\n").trim();
    if (raw.length === 0) return null;
    if (raw === "[DONE]") return null;
    try {
      const data: unknown = JSON.parse(raw) as unknown;
      return { type: "data", data, raw } as SseEvent;
    } catch {
      return { type: "malformed", raw };
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined) buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n").replace(/\r(?!\n)/g, "\n");
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const ev = flushFrame(frame);
        if (ev !== null) yield ev;
        sep = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode();
    const tail = buffer.trim();
    if (tail.length > 0) {
      const ev = flushFrame(tail);
      if (ev !== null) yield ev;
    }
  } finally {
    reader.releaseLock();
  }
}

export interface CrossmintClient {
  readonly isConfigured: boolean;
  startAgentCheckout(params: StartAgentCheckoutParams): Promise<StartAgentCheckoutResult>;
  /** Typed variant: resolves to a `not_configured` outcome instead of throwing when no key is set. */
  tryStartAgentCheckout(params: StartAgentCheckoutParams): Promise<StartAgentCheckoutOutcome>;
  getAgentCheckout(params: { userId: string; crossmintRunId: string }): Promise<unknown>;
  cancelAgentCheckout(params: { userId: string; crossmintRunId: string }): Promise<void>;
  submitPaymentMessage(params: {
    userId?: string;
    crossmintRunId: string;
    interactionRequestId: string;
    orderIntentId: string;
  }): Promise<string>;
  streamEvents(streamUrl: string, signal?: AbortSignal | string, userId?: string): AsyncGenerator<SseEvent>;
  ensureBrowserProfileId(userId: string | { userId: string; existingProfileId?: string | null }): Promise<string>;
  createBuyerProfile(userId: string, address: unknown): Promise<unknown>;
  createOrderIntent(
    userId: string,
    params: { paymentMethodId: string; maxAmountMinor: number | bigint; currency: string },
  ): Promise<unknown>;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function deriveIdempotencyKey(seed: string): Promise<string> {
  return sha256Hex(seed);
}

function safeHttpsUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function createCrossmintClient(options: CrossmintClientOptions): CrossmintClient {
  const baseUrl = (options.baseUrl ?? CROSSMINT_DEFAULT_BASE_URL).replace(/\/+$/, "");
  if (baseUrl.includes("menta.crossmint.com")) {
    throw new CrossmintError(0, "crossmint_mcp_endpoint_forbidden", "The hosted Crossmint MCP endpoint is not used; REST/SSE only.");
  }
  const apiKey = options.apiKey ?? "";
  const isConfigured = apiKey.length > 0;
  const fetchFn: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const clock: Clock = options.clock ?? systemClock;
  void clock;

  const headersFor = (userId: string): Record<string, string> => ({
    "content-type": "application/json",
    "X-API-KEY": apiKey,
    "x-crossmint-user-id": userId,
  });

  async function request(userId: string, path: string, init: RequestInit): Promise<Response> {
    const res = await fetchFn(`${baseUrl}${path}`, {
      ...init,
      headers: { ...headersFor(userId), ...((init.headers as Record<string, string> | undefined) ?? {}) },
    });
    return res;
  }

  async function errorFrom(res: Response): Promise<CrossmintError> {
    let code = `http_${res.status}`;
    let message = `Crossmint request failed (${res.status})`;
    try {
      const body: unknown = await res.clone().json();
      const rec = recordOf(body);
      const c = stringField(rec, "code") ?? stringField(recordOf(rec?.["error"]), "code");
      const m = stringField(rec, "message") ?? stringField(rec, "error") ?? stringField(recordOf(rec?.["error"]), "message");
      if (c !== null) code = c;
      if (m !== null) message = m;
    } catch {
      try {
        const text = (await res.clone().text()).trim();
        if (text.length > 0) {
          if (text.includes("browser_location_unsupported")) code = "browser_location_unsupported";
          else if (text.length <= 200) code = text;
        }
      } catch {
        // keep defaults
      }
    }
    return new CrossmintError(res.status, code, message);
  }

  async function parseStart(res: Response): Promise<StartAgentCheckoutResult> {
    if (!res.ok) throw await errorFrom(res);
    const body: unknown = await res.json().catch(() => null);
    const rec = recordOf(body);
    const id = stringField(rec, "id") ?? stringField(rec, "crossmintRunId") ?? stringField(rec, "runId") ?? "";
    const streamUrl = stringField(rec, "streamUrl") ?? stringField(rec, "stream_url") ?? "";
    return { crossmintRunId: id, id, streamUrl, status: stringField(rec, "status"), raw: body };
  }

  const ensureConfigured = (): void => {
    if (!isConfigured) throw new CrossmintError(0, "not_configured", "CROSSMINT_API_KEY is not set.");
  };

  const client: CrossmintClient = {
    isConfigured,
    async tryStartAgentCheckout(params) {
      if (!isConfigured) return { kind: "not_configured", missing: ["CROSSMINT_API_KEY"] };
      return { kind: "started", result: await client.startAgentCheckout(params) };
    },
    async startAgentCheckout(params) {
      ensureConfigured();
      const parsedUrl = safeHttpsUrl(params.canonicalCheckoutUrl);
      if (parsedUrl === null) {
        throw new CrossmintError(0, "invalid_canonical_checkout_url", "canonicalCheckoutUrl must be a clean HTTPS merchant URL.");
      }
      const body: Record<string, unknown> = {
        request: { startUrl: params.canonicalCheckoutUrl, task: params.task },
        constraints: {
          maxCost: { amount: formatMinorToDecimal(params.maxCostMinor, params.currency), currency: params.currency },
        },
      };
      if (params.buyerProfileId) body["buyerProfileId"] = params.buyerProfileId;
      const browser: Record<string, unknown> = {};
      if (params.browserProfileId) browser["profileId"] = params.browserProfileId;
      if (params.browserLocation !== undefined && params.browserLocation !== null) {
        browser["location"] =
          typeof params.browserLocation === "string"
            ? { type: "country", countryCode: params.browserLocation }
            : params.browserLocation;
      }
      if (Object.keys(browser).length > 0) body["browser"] = browser;
      const idempotencyKey =
        params.idempotencyKey ??
        (params.runID !== undefined
          ? await sha256Hex(`agent-checkout:${params.userId}:${params.runID}:${params.canonicalCheckoutUrl}:${params.currency}`)
          : await sha256Hex(`agent-checkout:${params.userId}:${params.canonicalCheckoutUrl}:${params.currency}:${formatMinorToDecimal(params.maxCostMinor, params.currency)}`));
      const res = await request(params.userId, "/agent-checkouts", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(body),
      });
      return parseStart(res);
    },

    async getAgentCheckout(params) {
      ensureConfigured();
      const res = await request(params.userId, `/agent-checkouts/${encodeURIComponent(params.crossmintRunId)}`, { method: "GET" });
      if (!res.ok) throw await errorFrom(res);
      return res.json().catch(() => null);
    },

    async cancelAgentCheckout(params) {
      ensureConfigured();
      const res = await request(params.userId, `/agent-checkouts/${encodeURIComponent(params.crossmintRunId)}/cancel`, { method: "POST" });
      if (!res.ok && res.status !== 409) throw await errorFrom(res);
    },

    async submitPaymentMessage(params) {
      ensureConfigured();
      const messageId = `msg_${(await sha256Hex(`${params.crossmintRunId}:${params.interactionRequestId}`)).slice(0, 28)}`;
      const body = {
        id: messageId,
        requestId: params.interactionRequestId,
        kind: "payment",
        orderIntentId: params.orderIntentId,
      };
      const res = await request(params.userId ?? "", `/agent-checkouts/${encodeURIComponent(params.crossmintRunId)}/messages`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (!res.ok && res.status !== 409) throw await errorFrom(res);
      return messageId;
    },

    async *streamEvents(streamUrl, signalOrUserId, maybeUserId) {
      ensureConfigured();
      const signal = typeof signalOrUserId === "string" ? undefined : signalOrUserId;
      const userId = typeof signalOrUserId === "string" ? signalOrUserId : (maybeUserId ?? "");
      const res = await fetchFn(streamUrl, {
        method: "GET",
        headers: {
          "X-API-KEY": apiKey,
          "x-crossmint-user-id": userId,
          accept: "text/event-stream",
        },
        ...(signal !== undefined ? { signal } : {}),
      });
      if (!res.ok) throw await errorFrom(res);
      if (res.body === null) return;
      yield* parseSseStream(res.body);
    },

    async ensureBrowserProfileId(input) {
      ensureConfigured();
      const userId = typeof input === "string" ? input : input.userId;
      const existing = typeof input === "string" ? null : (input.existingProfileId ?? null);
      if (existing) return existing;
      const createRes = await request(userId, "/browser-profiles", {
        method: "POST",
        body: JSON.stringify({ label: "PressBuy shopping profile" }),
      });
      if (createRes.ok) {
        const body = recordOf(await createRes.json().catch(() => null));
        const id = stringField(body, "id");
        if (id !== null) return id;
        throw new CrossmintError(createRes.status, "missing_profile_id");
      }
      if (createRes.status === 409) {
        const listRes = await request(userId, "/browser-profiles", { method: "GET" });
        if (listRes.ok) {
          const body: unknown = await listRes.json().catch(() => null);
          const rec = recordOf(body);
          const arr = Array.isArray(rec?.["profiles"])
            ? rec["profiles"]
            : Array.isArray(rec?.["data"])
              ? rec["data"]
              : Array.isArray(body)
                ? body
                : [];
          for (const item of arr) {
            const id = stringField(recordOf(item), "id");
            if (id !== null) return id;
          }
          const direct = stringField(rec, "id");
          if (direct !== null) return direct;
        }
        throw new CrossmintError(409, "browser_profile_conflict_unresolved");
      }
      throw await errorFrom(createRes);
    },

    async createBuyerProfile(userId, address) {
      ensureConfigured();
      const res = await request(userId, "/buyer-profiles", { method: "POST", body: JSON.stringify(address) });
      if (!res.ok) throw await errorFrom(res);
      return res.json().catch(() => null);
    },

    async createOrderIntent(userId, params) {
      ensureConfigured();
      const body = {
        paymentMethodId: params.paymentMethodId,
        maxAmount: { amount: formatMinorToDecimal(params.maxAmountMinor, params.currency), currency: params.currency },
        maxAmountMinor: typeof params.maxAmountMinor === "bigint" ? Number(params.maxAmountMinor) : params.maxAmountMinor,
        currency: params.currency,
      };
      const res = await request(userId, "/order-intents", { method: "POST", body: JSON.stringify(body) });
      if (!res.ok) throw await errorFrom(res);
      return res.json().catch(() => null);
    },
  };
  return client;
}

export type CrossmintClientHandle =
  | { readonly kind: "configured"; readonly client: CrossmintClient }
  | { readonly kind: "not_configured"; readonly missing: readonly string[]; readonly client: CrossmintClient };

/** Env factory: typed `not_configured` handle (never fetches) when CROSSMINT_API_KEY is absent. */
export function createCrossmintClientFromEnv(
  env: EnvBag,
  options?: { readonly fetch?: FetchLike; readonly clock?: Clock },
): CrossmintClientHandle {
  const config = resolveCrossmintConfig(env);
  if (config.kind === "not_configured") {
    return {
      kind: "not_configured",
      missing: config.missing,
      client: createCrossmintClient({ apiKey: null, fetch: options?.fetch, clock: options?.clock }),
    };
  }
  return {
    kind: "configured",
    client: createCrossmintClient({ apiKey: config.apiKey, baseUrl: config.baseUrl, fetch: options?.fetch, clock: options?.clock }),
  };
}

export async function startWithLocationFallback(
  client: CrossmintClient,
  params: StartAgentCheckoutParams,
): Promise<StartAgentCheckoutResult & { readonly usedFallbackLocation: boolean; readonly browserLocation: string | null }> {
  try {
    const result = await client.startAgentCheckout(params);
    return { ...result, usedFallbackLocation: false, browserLocation: typeof params.browserLocation === "string" ? params.browserLocation : null };
  } catch (err) {
    const code = err instanceof CrossmintError ? err.code : err instanceof Error ? err.message : "";
    if (!code.includes("browser_location_unsupported")) throw err;
    const fallbackParams: StartAgentCheckoutParams = { ...params, browserLocation: "US" };
    const result = await client.startAgentCheckout(fallbackParams);
    return { ...result, usedFallbackLocation: true, browserLocation: "US" };
  }
}

export interface LockerFallbackOptions {
  readonly event?: unknown;
  readonly fallbackStreetBuyerProfileId?: string | null;
}

export async function startWithLockerFallback(
  client: CrossmintClient,
  params: StartAgentCheckoutParams,
  optionsOrFallbackId?: LockerFallbackOptions | string | null,
): Promise<
  StartAgentCheckoutResult & {
    readonly usedStreetFallback: boolean;
    readonly usedFallbackStreetProfile: boolean;
    readonly buyerProfileId: string | null;
  }
> {
  const opts: LockerFallbackOptions =
    typeof optionsOrFallbackId === "string"
      ? { fallbackStreetBuyerProfileId: optionsOrFallbackId }
      : (optionsOrFallbackId ?? {});
  const fallbackId = opts.fallbackStreetBuyerProfileId ?? null;
  const shouldFallback = opts.event !== undefined ? isLockerRejection(opts.event) : false;
  try {
    if (shouldFallback && fallbackId) {
      const result = await client.startAgentCheckout({ ...params, buyerProfileId: fallbackId });
      return { ...result, usedStreetFallback: true, usedFallbackStreetProfile: true, buyerProfileId: fallbackId };
    }
    const result = await client.startAgentCheckout(params);
    return { ...result, usedStreetFallback: false, usedFallbackStreetProfile: false, buyerProfileId: params.buyerProfileId ?? null };
  } catch (err) {
    if (fallbackId && !shouldFallback) {
      const all: string[] = [];
      if (err instanceof CrossmintError) all.push(err.code, err.message);
      else if (err instanceof Error) all.push(err.message);
      if (isLockerRejection(all.join(" "))) {
        const result = await client.startAgentCheckout({ ...params, buyerProfileId: fallbackId });
        return { ...result, usedStreetFallback: true, usedFallbackStreetProfile: true, buyerProfileId: fallbackId };
      }
    }
    throw err;
  }
}
