import { getAccessToken } from "@/hooks/useAuth";
import { BACKEND_URL, ApiRequestError } from "@/lib/backend";

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getAccessToken();
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  let response: Response;
  try {
    response = await fetch(`${BACKEND_URL}${path}`, { ...init, headers });
  } catch {
    throw new ApiRequestError(0, "network_error", "Could not reach the PressBuy server. Check your connection and try again.");
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.ok) {
    const body = contentType.includes("json") ? ((await response.json().catch(() => null)) as { error?: string; code?: string } | null) : null;
    throw new ApiRequestError(response.status, body?.code ?? "request_failed", body?.error ?? `Request failed (${response.status})`);
  }
  if (contentType.includes("json")) return (await response.json()) as T;
  return (await response.blob()) as T;
}

export function money(minor: number, currency: string): string {
  const value = (minor / 100).toFixed(2);
  if (currency === "AUD") return `A$${value}`;
  if (currency === "GBP") return `£${value}`;
  return `$${value}`;
}

export function phaseLabel(phase: string, escalation?: string | null): string {
  if (phase === "needsAction") {
    if (escalation === "three_ds") return "3DS Auth";
    if (escalation === "price_drift") return "Price changed";
    if (escalation === "spending_limit") return "Spending limit";
    if (escalation === "disambiguate") return "Pick the item";
    return "Action needed";
  }
  const labels: Record<string, string> = {
    scanning: "Scanning",
    awaitingConfirm: "Confirm buy",
    undoWindow: "Undo window",
    cancelling: "Cancelling",
    ordering: "Ordering",
    purchased: "Purchased",
    shipped: "Shipped",
    delivered: "Delivered",
    cancelled: "Cancelled",
    failed: "Failed",
  };
  return labels[phase] ?? phase;
}

export function isLivePhase(phase: string): boolean {
  return !["delivered", "cancelled", "failed"].includes(phase);
}
