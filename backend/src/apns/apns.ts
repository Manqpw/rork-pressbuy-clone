import { SignJWT, importPKCS8 } from "jose";
import type { CryptoKey } from "jose";
import { APNS_MAX_PAYLOAD_BYTES, type ActivityAttributesPayload, type ContentState } from "../types/contracts.js";
import type { Clock, EnvBag, FetchLike } from "../types/ports.js";
import { systemClock } from "../types/ports.js";

export const APNS_JWT_CACHE_MS = 50 * 60 * 1000;
const APNS_JWT_CACHE_SEC = 50 * 60;
// Re-exported payload ceiling: every payload is clamped strictly below this many UTF-8 bytes.
export const APNS_PAYLOAD_LIMIT_BYTES = APNS_MAX_PAYLOAD_BYTES;
export const LIVE_ACTIVITY_TOPIC = "com.pressbuy.app.push-type.liveactivity";

type NowSource = Clock | { nowMs(): number } | (() => number) | undefined;
function nowMsOf(source: NowSource): number {
  if (source === undefined) return Date.now();
  if (typeof source === "function") return source();
  return source.nowMs();
}

function normaliseP8(p8: string): string {
  const trimmed = p8.trim();
  if (trimmed.includes("-----BEGIN")) return trimmed;
  const b64 = trimmed.replace(/\s+/g, "");
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64));
  return `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`;
}

export class ApnsJwtCache {
  readonly keyId: string;
  readonly teamId: string;
  private readonly privateKeyP8: string;
  private readonly clock: NowSource;
  private cachedToken: string | null = null;
  private cachedAtMs = 0;
  private cachedTtlMs = APNS_JWT_CACHE_MS;
  private keyPromise: Promise<CryptoKey> | null = null;
  private tokenPromise: Promise<string> | null = null;

  constructor(params: { keyId: string; teamId: string; privateKeyP8: string; clock?: NowSource; ttlMs?: number }) {
    this.keyId = params.keyId;
    this.teamId = params.teamId;
    this.privateKeyP8 = params.privateKeyP8;
    this.clock = params.clock;
    if (params.ttlMs !== undefined) {
      const clamped = Math.min(60 * 60 * 1000, Math.max(20 * 60 * 1000, params.ttlMs));
      this.cachedTtlMs = clamped;
    }
  }

  get expiresAtMs(): number {
    return this.cachedAtMs + this.cachedTtlMs;
  }

  async getToken(): Promise<string> {
    const now = nowMsOf(this.clock);
    if (this.cachedToken !== null && now - this.cachedAtMs < this.cachedTtlMs) return this.cachedToken;
    if (this.tokenPromise !== null) return this.tokenPromise;
    this.tokenPromise = this.signNewToken(now).finally(() => {
      this.tokenPromise = null;
    });
    return this.tokenPromise;
  }

  private async signNewToken(now: number): Promise<string> {
    if (this.keyPromise === null) {
      this.keyPromise = importPKCS8(normaliseP8(this.privateKeyP8), "ES256");
    }
    const key = await this.keyPromise;
    const iat = Math.floor(now / 1000);
    const ttlSec = Math.floor(this.cachedTtlMs / 1000) || APNS_JWT_CACHE_SEC;
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: this.keyId })
      .setIssuer(this.teamId)
      .setIssuedAt(iat)
      .setExpirationTime(iat + ttlSec)
      .sign(key);
    this.cachedToken = token;
    this.cachedAtMs = now;
    return token;
  }
  // alias
  async token(): Promise<string> {
    return this.getToken();
  }
}

export interface LiveActivityAlert {
  readonly title: string;
  readonly body: string;
}

export interface BuildLiveActivityRequestParams {
  readonly event: "start" | "update" | "end";
  readonly token: string;
  readonly contentState: ContentState;
  readonly attributes?: ActivityAttributesPayload;
  readonly alert?: LiveActivityAlert;
  readonly priority: 5 | 10 | number;
  readonly staleDateEpochSec?: number;
  readonly dismissalDateEpochSec?: number;
  readonly nowEpochSec?: number;
}

export interface BuiltApnsRequest {
  readonly token: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
  readonly path: string;
}

function cloneContentState(cs: ContentState): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cs)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function buildLiveActivityRequest(params: BuildLiveActivityRequestParams): BuiltApnsRequest {
  const now = params.nowEpochSec ?? Math.floor(Date.now() / 1000);
  const headers: Record<string, string> = {
    "apns-push-type": "liveactivity",
    "apns-topic": LIVE_ACTIVITY_TOPIC,
    "apns-priority": String(params.priority === 10 ? 10 : 5),
    "apns-expiration": "0",
  };
  if (params.event === "end") {
    headers["dismissal-date"] = String(params.dismissalDateEpochSec ?? now);
  }
  const aps: Record<string, unknown> = {
    timestamp: now,
    event: params.event,
    "content-state": cloneContentState(params.contentState),
  };
  if (params.alert !== undefined) {
    aps["alert"] = { title: params.alert.title, body: params.alert.body };
  } else if (params.event === "start") {
    aps["alert"] = { title: "", body: "" };
  }
  if (params.staleDateEpochSec !== undefined) aps["stale-date"] = params.staleDateEpochSec;
  if (params.dismissalDateEpochSec !== undefined && params.event !== "end") {
    aps["dismissal-date"] = params.dismissalDateEpochSec;
  }
  if (params.event === "end" && params.dismissalDateEpochSec !== undefined) {
    aps["dismissal-date"] = params.dismissalDateEpochSec;
  }
  const body: Record<string, unknown> = { aps };
  if (params.event === "start") {
    body["attributes-type"] = "PurchaseActivityAttributes";
    if (params.attributes !== undefined) body["attributes"] = { ...params.attributes };
    body["input-push-token"] = 1;
    body["relevance-score"] = 100.0;
  }
  return { token: params.token, headers, body, path: `/3/device/${params.token}` };
}

export function buildWalletOrderPushRequest(token: string): BuiltApnsRequest {
  return {
    token,
    headers: {
      "apns-push-type": "alert",
      "apns-topic": "order.com.pressbuy.purchase",
      "apns-priority": "10",
      "apns-expiration": "0",
    },
    body: {},
    path: `/3/device/${token}`,
  };
}

const encoder = new TextEncoder();
export function utf8ByteLength(value: string): number {
  return encoder.encode(value).length;
}

function truncateToCodePoints(value: string, maxCodePoints: number): string {
  const points = Array.from(value);
  if (points.length <= maxCodePoints) return value;
  if (maxCodePoints <= 1) return "…";
  return `${points.slice(0, maxCodePoints - 1).join("")}…`;
}

function collectTruncatableStrings(node: unknown, path: string[], out: { path: string[]; length: number }[]): void {
  if (typeof node === "string") {
    const last = path[path.length - 1] ?? "";
    if (last === "title" || last === "subtitle" || last === "summary" || last === "body" || last === "") {
      out.push({ path: [...path], length: Array.from(node).length });
    }
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((v, i) => collectTruncatableStrings(v, [...path, String(i)], out));
    return;
  }
  if (typeof node === "object" && node !== null) {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      collectTruncatableStrings(v, [...path, k], out);
    }
  }
}

function setAtPath(root: unknown, path: readonly string[], value: string): void {
  let cur: unknown = root;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i] ?? "";
    if (typeof cur === "object" && cur !== null) cur = (cur as Record<string, unknown>)[key];
  }
  const last = path[path.length - 1] ?? "";
  if (typeof cur === "object" && cur !== null) {
    if (Array.isArray(cur)) cur[Number(last)] = value;
    else (cur as Record<string, unknown>)[last] = value;
  }
}
function getAtPath(root: unknown, path: readonly string[]): unknown {
  let cur: unknown = root;
  for (const key of path) {
    if (typeof cur === "object" && cur !== null) cur = (cur as Record<string, unknown>)[key];
    else return undefined;
  }
  return cur;
}

export function clampPayloadToLimit<T>(payload: T): T {
  const limit = APNS_MAX_PAYLOAD_BYTES - 1; // guarantee strictly < 3800
  let clone: unknown = JSON.parse(JSON.stringify(payload) as string) as unknown;
  let guard = 0;
  while (utf8ByteLength(JSON.stringify(clone)) > limit && guard < 200) {
    guard++;
    const candidates: { path: string[]; length: number }[] = [];
    collectTruncatableStrings(clone, [], candidates);
    const usable = candidates.filter((c) => c.length > 1);
    if (usable.length === 0) break;
    usable.sort((a, b) => b.length - a.length);
    const target = usable[0] as { path: string[]; length: number };
    const current = getAtPath(clone, target.path);
    if (typeof current !== "string") break;
    const excessBytes = utf8ByteLength(JSON.stringify(clone)) - limit;
    // Estimate code points to remove: at least excess, at most half the string
    const points = Array.from(current);
    let remove = Math.min(points.length - 1, Math.max(1, excessBytes));
    // For very large strings, halving converges fast while keeping ellipsis semantics
    if (points.length > 1000) remove = Math.max(remove, Math.floor(points.length / 2));
    const newLength = Math.max(1, points.length - remove);
    setAtPath(clone, target.path, truncateToCodePoints(current, newLength));
  }
  // Last resort: if still over (no truncatable fields), truncate a title-like field if present at top
  if (utf8ByteLength(JSON.stringify(clone)) > limit && typeof clone === "object" && clone !== null) {
    const rec = clone as Record<string, unknown>;
    for (const key of ["title", "subtitle", "summary"]) {
      if (typeof rec[key] === "string") {
        rec[key] = truncateToCodePoints(rec[key] as string, 1);
        break;
      }
    }
  }
  return clone as T;
}

export interface ApnsSendResult {
  readonly ok: boolean;
  readonly status: number;
  readonly reason: string | null;
  readonly notConfigured?: boolean;
  readonly kind: "sent" | "failed" | "not_configured";
}

export interface ApnsSendRequest {
  readonly token: string;
  readonly headers: Record<string, string>;
  readonly body: string | Record<string, unknown>;
}

export interface ApnsSender {
  readonly isConfigured: boolean;
  send(request: ApnsSendRequest): Promise<ApnsSendResult>;
  sendBuilt(request: BuiltApnsRequest): Promise<ApnsSendResult>;
}

class SenderImpl implements ApnsSender {
  readonly isConfigured = true;
  private readonly jwtCache: ApnsJwtCache;
  private readonly host: string;
  private readonly fetchFn: FetchLike;
  private readonly onTokenGone: ((token: string) => void) | undefined;
  constructor(jwtCache: ApnsJwtCache, host: string, fetchFn: FetchLike, onTokenGone?: (token: string) => void) {
    this.jwtCache = jwtCache;
    this.host = host;
    this.fetchFn = fetchFn;
    this.onTokenGone = onTokenGone;
  }
  async send(request: ApnsSendRequest): Promise<ApnsSendResult> {
    const jwt = await this.jwtCache.getToken();
    const bodyString = typeof request.body === "string" ? request.body : JSON.stringify(clampPayloadToLimit(request.body));
    const res = await this.fetchFn(`${this.host}/3/device/${request.token}`, {
      method: "POST",
      headers: { authorization: `bearer ${jwt}`, "content-type": "application/json", ...request.headers },
      body: bodyString,
    });
    let reason: string | null = null;
    if (!res.ok) {
      try {
        const j: unknown = await res.json();
        if (typeof j === "object" && j !== null) {
          const r = (j as Record<string, unknown>)["reason"];
          if (typeof r === "string") reason = r;
        }
      } catch {
        reason = null;
      }
      if (res.status === 410) this.onTokenGone?.(request.token);
    }
    return { ok: res.ok, status: res.status, reason: res.ok ? null : (reason ?? `http_${res.status}`), kind: res.ok ? "sent" : "failed" };
  }
  async sendBuilt(request: BuiltApnsRequest): Promise<ApnsSendResult> {
    return this.send({ token: request.token, headers: request.headers, body: request.body });
  }
}

class NotConfiguredSender implements ApnsSender {
  readonly isConfigured = false;
  async send(_request: ApnsSendRequest): Promise<ApnsSendResult> {
    void _request;
    return { ok: false, status: 0, reason: "not_configured", notConfigured: true, kind: "not_configured" };
  }
  async sendBuilt(_request: BuiltApnsRequest): Promise<ApnsSendResult> {
    void _request;
    return { ok: false, status: 0, reason: "not_configured", notConfigured: true, kind: "not_configured" };
  }
}

export const notConfiguredApnsSender: ApnsSender = new NotConfiguredSender();
export function createNotConfiguredApnsSender(): ApnsSender {
  return new NotConfiguredSender();
}

export function createApnsSender(
  env: EnvBag,
  options?: { fetch?: FetchLike; clock?: Clock | { nowMs(): number }; onTokenGone?: (token: string) => void; jwtCache?: ApnsJwtCache },
): ApnsSender {
  const keyP8 = env["APNS_KEY_P8"];
  const keyId = env["APNS_KEY_ID"];
  const teamId = env["APNS_TEAM_ID"];
  if (!keyP8 || !keyId || !teamId) {
    if (options?.jwtCache === undefined && (keyP8 || keyId || teamId)) return new NotConfiguredSender();
    if (options?.jwtCache === undefined) return new NotConfiguredSender();
  }
  const jwtCache =
    options?.jwtCache ??
    new ApnsJwtCache({
      keyId: keyId ?? "",
      teamId: teamId ?? "",
      privateKeyP8: keyP8 ?? "",
      clock: options?.clock ?? systemClock,
    });
  const envName = (env["APNS_ENVIRONMENT"] ?? "production").toLowerCase();
  const host = envName === "production" || envName === "prod" ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com";
  const fetchFn: FetchLike = options?.fetch ?? ((input, init) => fetch(input, init));
  return new SenderImpl(jwtCache, host, fetchFn, options?.onTokenGone);
}
