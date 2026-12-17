import { describe, expect, test } from "bun:test";
import { handleRequest } from "../src/app/routes";
import { resetRuntimeForTests } from "../src/app/runtime";

process.env["PRESSBUY_LOCAL_AUTH"] = "1";
process.env["PRESSBUY_DATA_DIR"] = `/tmp/pressbuy-flow-${process.pid}`;

async function call(path: string, init: RequestInit = {}, token?: string): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return handleRequest(new Request(`http://127.0.0.1:43188${path}`, { ...init, headers }));
}

describe("pressbuy flow", () => {
  test("local sign-in, capture, confirm, bake-off, and pay setup", async () => {
    resetRuntimeForTests();
    const runID = `run_flow_${crypto.randomUUID()}`;
    const login = await call("/v1/auth/local", { method: "POST", body: JSON.stringify({ email: "flow@pressbuy.local", name: "Flow" }) });
    expect(login.status).toBe(200);
    const session = (await login.json()) as { access_token: string };
    const token = session.access_token;

    const denied = await call("/v1/runs");
    expect(denied.status).toBe(401);

    const profile = await call("/v1/profile", {}, token);
    expect(profile.status).toBe(200);

    const imageBlocked = await call("/v1/captures", {
      method: "POST",
      body: JSON.stringify({ runID: "run_image_blocked", triggerSource: "in_app", thumbnailFilename: "a.jpg", imageBase64: "abc", ocrBlocks: [] }),
    }, token);
    expect(imageBlocked.status).toBe(412);

    const digital = await call("/v1/captures", {
      method: "POST",
      body: JSON.stringify({ runID: "run_digital", triggerSource: "in_app", thumbnailFilename: "a.jpg", sourceURL: "https://example.com/ebook-digital-download", ocrBlocks: [{ text: "digital download ebook", x: 0, y: 0, width: 1, height: 1 }] }),
    }, token);
    expect(digital.status).toBe(422);

    const created = await call("/v1/captures", {
      method: "POST",
      body: JSON.stringify({
        runID,
        triggerSource: "in_app",
        thumbnailFilename: "a.jpg",
        sourceURL: "https://example.com/products/wool-throw",
        ocrBlocks: [{ text: "Wool throw blanket", x: 0, y: 0, width: 1, height: 0.1 }],
      }),
    }, token);
    expect(created.status).toBe(202);

    const detailResponse = await call(`/v1/runs/${runID}/detail`, {}, token);
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as { phase: string; vendorComparisons: Array<{ id: string; bucket: string }>; canModifyOrSwitchVendor: boolean };
    expect(detail.vendorComparisons.length).toBeGreaterThan(0);
    expect(detail.canModifyOrSwitchVendor).toBe(true);

    const other = detail.vendorComparisons.find((offer) => offer.bucket === "domestic_3p");
    if (other) {
      const patched = await call(`/v1/runs/${runID}/configuration`, {
        method: "PATCH",
        body: JSON.stringify({ selectedOfferId: other.id, variations: { size: "L" } }),
      }, token);
      expect(patched.status).toBe(200);
    }

    if (detail.phase === "awaitingConfirm" || detail.phase === "undoWindow") {
      const confirmed = await call(`/v1/runs/${runID}/confirm`, { method: "POST" }, token);
      expect(confirmed.status).toBe(200);
      const purchased = (await confirmed.json()) as { phase: string };
      expect(purchased.phase).toBe("purchased");
    }

    const locked = await call(`/v1/runs/${runID}/configuration`, {
      method: "PATCH",
      body: JSON.stringify({ variations: { size: "S" } }),
    }, token);
    expect(locked.status).toBe(409);

    const shipped = await call(`/v1/runs/${runID}/simulate`, { method: "POST", body: JSON.stringify({ event: "shipped" }) }, token);
    expect(shipped.status).toBe(200);
    const delivered = await call(`/v1/runs/${runID}/simulate`, { method: "POST", body: JSON.stringify({ event: "delivered" }) }, token);
    expect(delivered.status).toBe(200);
    expect(((await delivered.json()) as { phase: string }).phase).toBe("delivered");

    const summary = await call("/v1/bakeoff/summary?stage=vision", {}, token);
    expect(summary.status).toBe(200);
    const board = (await summary.json()) as { providers: unknown[] };
    expect(board.providers.length).toBe(4);

    const feeds = await call("/v1/bakeoff/summary?stage=price_feeds", {}, token);
    expect(((await feeds.json()) as { providers: unknown[] }).providers.length).toBe(8);

    const pay = await call("/v1/pay/buyer-profiles", {
      method: "POST",
      body: JSON.stringify({ kind: "locker", fullName: "Ada Buyer", email: "ada@example.com", phone: "+61400000000", addressLine1: "Locker 12", city: "Melbourne", region: "VIC", postalCode: "3207", countryCode: "AU" }),
    }, token);
    expect(pay.status).toBe(200);
    expect(((await pay.json()) as { hasBuyerProfile: boolean }).hasBuyerProfile).toBe(true);

    const replay = await call("/v1/bakeoff/replay", { method: "POST", body: JSON.stringify({ limit: 5 }) }, token);
    expect(replay.status).toBe(200);
  }, { timeout: 20_000 });
});
