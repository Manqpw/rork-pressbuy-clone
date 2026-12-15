import type { BakeoffStage, CaptureRequest, ConfigurationPatch, PayBuyerProfileRequest, PayOrderIntentRequest, ShoppingProfilePatch } from "../types/contracts";
import { ApiError, Orchestrator } from "./orchestrator";
import { getRuntime, issueLocalToken, type Runtime } from "./runtime";
import { verifyAppleOrderAuthorization } from "../wallet/walletOrderSigner";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: CORS_HEADERS });
}

function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) return json({ error: err.message, code: err.code }, err.status);
  const message = err instanceof Error ? err.message : "Request failed";
  return json({ error: message, code: "request_failed" }, 500);
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.trim() === "") return {};
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return parsed as Record<string, unknown>;
}

function withSigning(detail: Awaited<ReturnType<Orchestrator["detail"]>>, runtime: Runtime) {
  return {
    ...detail,
    walletOrder: { ...detail.walletOrder, signingConfigured: runtime.signerConfigured() },
  };
}

const STAGES: readonly BakeoffStage[] = ["vision", "visual_search", "price_feeds", "fx_tax", "checkout", "deep_links"];

export async function handleRequest(request: Request, env?: Record<string, string | undefined>): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  const url = new URL(request.url);
  const runtime = await getRuntime(env ?? (process.env as Record<string, string | undefined>));
  const orch = runtime.orchestrator;

  try {
    if (url.pathname === "/ping" && request.method === "GET") {
      return json({ ok: true, now: new Date().toISOString() });
    }
    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({ ok: true });
    }
    if (url.pathname === "/v1/auth/local" && request.method === "POST") {
      if (!runtime.localAuth) return json({ error: "Local sign-in is disabled.", code: "local_auth_disabled" }, 404);
      const body = await readJson(request);
      const email = typeof body["email"] === "string" && body["email"].trim() !== "" ? body["email"].trim() : "guest@pressbuy.local";
      const name = typeof body["name"] === "string" && body["name"].trim() !== "" ? body["name"].trim() : "PressBuy guest";
      return json(issueLocalToken(email, name));
    }
    if (url.pathname === "/v1/auth/config" && request.method === "GET") {
      return json({ localAuth: runtime.localAuth });
    }

    const walletMatch = url.pathname.match(/^\/v1\/wallet\/v1\/devices\/([^/]+)\/registrations\/([^/]+)(?:\/([^/]+))?$/);
    if (walletMatch && (request.method === "POST" || request.method === "DELETE" || request.method === "GET")) {
      return handleWallet(request, runtime, walletMatch, url);
    }
    if (url.pathname.startsWith("/v1/wallet/v1/orders/") && request.method === "GET") {
      return handleWalletOrder(request, runtime, url);
    }
    if (url.pathname === "/v1/wallet/v1/log" && request.method === "POST") {
      return json({ ok: true });
    }

    const identity = await runtime.verify(request.headers.get("Authorization"));
    if (url.pathname.startsWith("/v1/") && identity === null) {
      return json({ error: "Sign in to continue.", code: "unauthorized" }, 401);
    }
    const userID = identity?.userId ?? "";

    if (url.pathname === "/v1/profile" && request.method === "GET") {
      return json(await runtime.store.getOrCreateProfile(userID));
    }
    if (url.pathname === "/v1/profile" && request.method === "PUT") {
      const patch = (await readJson(request)) as ShoppingProfilePatch;
      await runtime.store.getOrCreateProfile(userID);
      const updated = await runtime.store.patchProfile(userID, patch);
      return json(updated ?? (await runtime.store.getOrCreateProfile(userID)));
    }
    if (url.pathname === "/v1/account" && request.method === "DELETE") {
      await runtime.store.deleteAccount(userID);
      return json({ deleted: true });
    }
    if (url.pathname === "/v1/devices/live-activity-tokens" && request.method === "POST") {
      const body = await readJson(request);
      await runtime.store.registerLiveActivityTokens({
        userID,
        pushToStartToken: typeof body["pushToStartToken"] === "string" ? body["pushToStartToken"] : undefined,
        runID: typeof body["runID"] === "string" ? body["runID"] : undefined,
        activityPushToken: typeof body["activityPushToken"] === "string" ? body["activityPushToken"] : undefined,
      });
      return json({ ok: true });
    }
    if (url.pathname === "/v1/captures" && request.method === "POST") {
      const body = (await readJson(request)) as unknown as CaptureRequest;
      const created = await orch.capture(userID, body);
      return json(created, 202);
    }
    if (url.pathname === "/v1/runs" && request.method === "GET") {
      const orders = await runtime.store.listOrderSummaries(userID);
      return json({ orders });
    }

    const runMatch = url.pathname.match(/^\/v1\/runs\/([^/]+)(?:\/([^/]+))?$/);
    if (runMatch) {
      const runID = decodeURIComponent(runMatch[1] ?? "");
      const action = runMatch[2] ?? "";
      if (action === "detail" && request.method === "GET") return json(withSigning(await orch.detail(userID, runID), runtime));
      if (action === "resume" && request.method === "POST") return json(withSigning(await orch.resumePricing(userID, runID), runtime));
      if (action === "events" && request.method === "GET") {
        const detail = withSigning(await orch.detail(userID, runID), runtime);
        const stream = new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode(`event: detail\ndata: ${JSON.stringify(detail)}\n\n`));
            controller.enqueue(encoder.encode(`: keep-alive\n\n`));
            controller.close();
          },
        });
        return new Response(stream, {
          headers: { ...CORS_HEADERS, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
        });
      }
      if (action === "configuration" && request.method === "PATCH") {
        const patch = (await readJson(request)) as ConfigurationPatch;
        return json(withSigning(await orch.updateConfiguration(userID, runID, patch), runtime));
      }
      if (action === "select-candidate" && request.method === "POST") {
        const body = await readJson(request);
        const candidateId = body["candidateId"] === null ? null : typeof body["candidateId"] === "string" ? body["candidateId"] : null;
        return json(withSigning(await orch.selectCandidate(userID, runID, candidateId), runtime));
      }
      if (action === "confirm" && request.method === "POST") return json(withSigning(await orch.confirm(userID, runID), runtime));
      if (action === "cancel" && request.method === "POST") return json(withSigning(await orch.cancel(userID, runID), runtime));
      if (action === "approve" && request.method === "POST") return json(withSigning(await orch.approve(userID, runID), runtime));
      if (action === "reconcile" && request.method === "POST") return json(withSigning(await orch.reconcile(userID, runID), runtime));
      if (action === "live-window" && request.method === "POST") {
        const body = await readJson(request);
        return json(withSigning(await orch.setLiveWindow(userID, runID, body["enabled"] === true), runtime));
      }
      if (action === "simulate" && request.method === "POST") {
        const body = await readJson(request);
        const event = typeof body["event"] === "string" ? body["event"] : "";
        return json(withSigning(await orch.simulate(userID, runID, event), runtime));
      }
    }

    if (url.pathname.startsWith("/v1/wallet/runs/") && url.pathname.endsWith("/archive") && request.method === "GET") {
      const runID = decodeURIComponent(url.pathname.slice("/v1/wallet/runs/".length, -"/archive".length));
      const run = await runtime.store.getRun(userID, runID);
      if (run === null) return json({ error: "That order was not found.", code: "not_found" }, 404);
      if (!runtime.signerConfigured()) {
        return json({ error: "Wallet signing is not configured.", code: "wallet_signing_not_configured" }, 503);
      }
      const archive = await runtime.signer.buildSignedArchive({
        runID,
        webServiceURL: `${url.origin}/v1/wallet`,
        authenticationToken: run.walletAuthToken,
        status: run.phase,
        merchantName: run.brandName,
        title: run.title,
        currencyCode: run.currencyCode ?? "AUD",
        landedBreakdown: run.landedBreakdown,
        landedTotalMinor: run.landedTotalMinor ?? undefined,
        paymentSummary: run.paymentSummary ?? undefined,
        shippingSummary: run.shippingSummary ?? undefined,
        carrierName: run.carrierName,
        trackingNumber: run.trackingNumber,
        estimatedDelivery: run.estimatedDelivery,
        orderConfirmationNumber: run.orderConfirmationNumber,
      });
      return new Response(archive, {
        headers: { ...CORS_HEADERS, "Content-Type": "application/vnd.apple.order", "Content-Disposition": `attachment; filename="${runID}.order"` },
      });
    }

    if (url.pathname === "/v1/bakeoff/summary" && request.method === "GET") {
      const stage = url.searchParams.get("stage") ?? "vision";
      if (!STAGES.includes(stage as BakeoffStage)) return json({ error: "Unknown bake-off stage.", code: "unknown_stage" }, 400);
      return json(await orch.bakeoffSummary(stage as BakeoffStage));
    }
    if (url.pathname === "/v1/bakeoff/replay" && request.method === "POST") {
      const body = await readJson(request);
      const limit = typeof body["limit"] === "number" ? body["limit"] : 20;
      return json(await orch.replay(limit));
    }

    if (url.pathname === "/v1/pay/status" && request.method === "GET") {
      const profile = await runtime.store.getOrCreateProfile(userID);
      return json({ crossmintConfigured: Boolean(runtime.env["CROSSMINT_API_KEY"]), profile });
    }
    if (url.pathname === "/v1/pay/buyer-profiles" && request.method === "POST") {
      const body = (await readJson(request)) as unknown as PayBuyerProfileRequest;
      const kind = body.kind === "street" ? "street" : "locker";
      await runtime.store.getOrCreateProfile(userID);
      const id = `local_${kind}_${userID}`;
      await runtime.store.setBuyerProfileID(userID, kind, id);
      const place = [body.fullName, body.addressLine1, body.city, body.region, body.postalCode].filter((part) => typeof part === "string" && part.trim() !== "").join(", ");
      await runtime.store.patchProfile(userID, {
        shippingSummary: `${kind === "locker" ? "Locker" : "Street"} · ${place || body.postalCode}`,
        postalCode: body.postalCode,
      });
      return json(await runtime.store.getOrCreateProfile(userID));
    }
    if (url.pathname === "/v1/pay/browser-profile" && request.method === "POST") {
      if (!runtime.env["CROSSMINT_API_KEY"]) {
        return json({ error: "Crossmint is not configured, so a browser profile cannot be created.", code: "crossmint_not_configured" }, 503);
      }
      await runtime.store.setBrowserProfileID(userID, `crossmint_browser_${userID}`);
      return json(await runtime.store.getOrCreateProfile(userID));
    }
    if (url.pathname === "/v1/pay/order-intents" && request.method === "POST") {
      const body = (await readJson(request)) as unknown as PayOrderIntentRequest;
      const kind = body.kind === "zero_fx" ? "zero_fx" : "domestic";
      const intentId = typeof body.paymentMethodId === "string" && body.paymentMethodId.trim() !== ""
        ? body.paymentMethodId.trim()
        : `local_intent_${kind}_${userID}`;
      const profile = await runtime.store.setOrderIntentID(userID, kind, intentId);
      if (body.cardBrand && body.cardLast4) {
        await runtime.store.patchProfile(userID, { maskedPaymentSummary: `${body.cardBrand} ••${body.cardLast4}` });
      }
      return json(profile ?? (await runtime.store.getOrCreateProfile(userID)));
    }

    return json({ error: "not_found", code: "not_found" }, 404);
  } catch (err) {
    if (err instanceof SyntaxError) return json({ error: "The request body was not valid JSON.", code: "invalid_json" }, 400);
    return errorResponse(err);
  }
}

async function handleWallet(
  request: Request,
  runtime: Runtime,
  match: RegExpMatchArray,
  url: URL,
): Promise<Response> {
  const deviceId = decodeURIComponent(match[1] ?? "");
  const orderTypeId = decodeURIComponent(match[2] ?? "");
  const orderId = match[3] ? decodeURIComponent(match[3]) : null;
  if (request.method === "GET" && orderId === null) {
    const since = Number(url.searchParams.get("ordersModifiedSince") ?? "0");
    const registrations = await runtime.store.listWalletRegistrationsForDevice(deviceId, orderTypeId, Number.isFinite(since) ? since : 0);
    const serialNumbers = registrations.map((item) => item.orderIdentifier);
    return json({ serialNumbers, lastUpdated: String(Number.isFinite(since) ? since : 0) });
  }
  if (orderId === null) return json({ error: "not_found", code: "not_found" }, 404);
  const order = await runtime.store.getWalletOrder(orderId);
  if (order === null) return json({ error: "not_found", code: "not_found" }, 404);
  if (!verifyAppleOrderAuthorization(request.headers.get("Authorization"), order.walletAuthToken)) {
    return json({ error: "unauthorized", code: "unauthorized" }, 401);
  }
  if (request.method === "POST") {
    const body = await readJson(request);
    const pushToken = typeof body["pushToken"] === "string" ? body["pushToken"] : "";
    const result = await runtime.store.registerWalletDevice({
      deviceLibraryIdentifier: deviceId,
      orderTypeIdentifier: orderTypeId,
      orderIdentifier: orderId,
      pushToken,
    });
    return json({ ok: true }, result.created ? 201 : 200);
  }
  if (request.method === "DELETE") {
    await runtime.store.unregisterWalletDevice({
      deviceLibraryIdentifier: deviceId,
      orderTypeIdentifier: orderTypeId,
      orderIdentifier: orderId,
    });
    return json({ ok: true });
  }
  return json({ error: "not_found", code: "not_found" }, 404);
}

async function handleWalletOrder(request: Request, runtime: Runtime, url: URL): Promise<Response> {
  const parts = url.pathname.split("/");
  const orderId = decodeURIComponent(parts[parts.length - 1] ?? "");
  const order = await runtime.store.getWalletOrder(orderId);
  if (order === null) return json({ error: "not_found", code: "not_found" }, 404);
  if (!verifyAppleOrderAuthorization(request.headers.get("Authorization"), order.walletAuthToken)) {
    return json({ error: "unauthorized", code: "unauthorized" }, 401);
  }
  const run = await runtime.store.getRunByID(orderId);
  if (run === null) return json({ error: "not_found", code: "not_found" }, 404);
  if (!runtime.signerConfigured()) {
    return json({ error: "Wallet signing is not configured.", code: "wallet_signing_not_configured" }, 503);
  }
  const archive = await runtime.signer.buildSignedArchive({
    runID: orderId,
    webServiceURL: `${url.origin}/v1/wallet`,
    authenticationToken: order.walletAuthToken,
    status: run.phase,
    merchantName: run.brandName,
    title: run.title,
    currencyCode: run.currencyCode ?? "AUD",
    landedBreakdown: run.landedBreakdown,
    landedTotalMinor: run.landedTotalMinor ?? undefined,
    paymentSummary: run.paymentSummary ?? undefined,
    shippingSummary: run.shippingSummary ?? undefined,
    carrierName: run.carrierName,
    trackingNumber: run.trackingNumber,
    estimatedDelivery: run.estimatedDelivery,
    orderConfirmationNumber: run.orderConfirmationNumber,
  });
  return new Response(archive, {
    headers: { ...CORS_HEADERS, "Content-Type": "application/vnd.apple.order" },
  });
}
