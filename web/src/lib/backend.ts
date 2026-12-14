import { getAccessToken } from "@/hooks/useAuth";
import type { ApiErrorBody, PayBuyerProfileRequest, PayOrderIntentRequest, PayStatusResponse, ShoppingProfile, ShoppingProfilePatch } from "./contracts";

function resolveBackendUrl(): string {
  const configured = import.meta.env.VITE_BACKEND_URL as string | undefined;
  if (configured) return configured.replace(/\/+$/, "");
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return "http://127.0.0.1:43188";
    }
    if (host.endsWith(".rork.live")) {
      return "https://1wt54nvmaw3yekepo2753-backend.rork.live";
    }
  }
  return "https://pressbuy-clone.rork.app";
}

export const BACKEND_URL: string = resolveBackendUrl();

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export function isNotReadyError(err: unknown): boolean {
  return err instanceof ApiRequestError && err.status === 404;
}

export function isCrossmintNotConfigured(err: unknown): boolean {
  return err instanceof ApiRequestError && err.status === 503 && err.code === "crossmint_not_configured";
}

async function fetchWithAuth(url: string, options: RequestInit = {}): Promise<Response> {
  const send = (accessToken: string | null) => {
    const headers = new Headers(options.headers);
    if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
    if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    return fetch(url, { ...options, headers });
  };
  const accessToken = await getAccessToken();
  const response = await send(accessToken);
  if (response.status !== 401 || !accessToken) return response;
  const renewed = await getAccessToken(accessToken);
  return renewed ? send(renewed) : response;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetchWithAuth(`${BACKEND_URL}${path}`, init);
  } catch {
    throw new ApiRequestError(0, "network_error", "Could not reach the PressBuy server. Check your connection and try again.");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const errBody = body as Partial<ApiErrorBody> | null;
    const message = typeof errBody?.error === "string" ? errBody.error : `Request failed (${response.status})`;
    const code = typeof errBody?.code === "string" ? errBody.code : response.status === 404 ? "not_found" : "request_failed";
    throw new ApiRequestError(response.status, code, message);
  }
  return body as T;
}

export const payApi = {
  getStatus: (): Promise<PayStatusResponse> => request<PayStatusResponse>("/v1/pay/status"),
  createBuyerProfile: (input: PayBuyerProfileRequest): Promise<ShoppingProfile> =>
    request<ShoppingProfile>("/v1/pay/buyer-profiles", { method: "POST", body: JSON.stringify(input) }),
  createBrowserProfile: (): Promise<ShoppingProfile> =>
    request<ShoppingProfile>("/v1/pay/browser-profile", { method: "POST", body: JSON.stringify({}) }),
  createOrderIntent: (input: PayOrderIntentRequest): Promise<ShoppingProfile> =>
    request<ShoppingProfile>("/v1/pay/order-intents", { method: "POST", body: JSON.stringify(input) }),
  updateProfile: (patch: ShoppingProfilePatch): Promise<ShoppingProfile> =>
    request<ShoppingProfile>("/v1/profile", { method: "PUT", body: JSON.stringify(patch) }),
};
