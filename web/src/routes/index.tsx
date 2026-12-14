import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { AppChrome, SignInPanel } from "@/components/AppChrome";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/useAuth";
import { api, isLivePhase, phaseLabel } from "@/lib/client";
import { countdownLabel } from "@/lib/labels";
import { ApiRequestError } from "@/lib/backend";

export const Route = createFileRoute("/")({
  component: OrdersPage,
});

interface OrderSummary {
  runID: string;
  phase: string;
  title: string;
  vendorName: string;
  priceDisplay: string;
  statusLine: string;
  dryRun: boolean;
  escalationKind: string | null;
  undoDeadlineEpochSec: number | null;
}

function OrdersPage() {
  const { user, isLoading } = useAuth();
  const navigate = useNavigate();
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [needsConsent, setNeedsConsent] = useState(false);
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(async () => {
    try {
      const data = await api<{ orders: OrderSummary[] }>("/v1/runs");
      setOrders(data.orders);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Orders could not be loaded.");
    } finally {
      setLoadingOrders(false);
    }
  }, []);

  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  async function capture(body: Record<string, unknown>) {
    setCapturing(true);
    setError(null);
    try {
      const created = await api<{ runID: string }>("/v1/captures", {
        method: "POST",
        body: JSON.stringify({
          runID: `run_${crypto.randomUUID()}`,
          triggerSource: "in_app",
          thumbnailFilename: "capture.jpg",
          ...body,
        }),
      });
      setNeedsConsent(false);
      setPendingImage(null);
      await load();
      await navigate({ to: "/orders/$runID", params: { runID: created.runID } });
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "consent_required") {
        setNeedsConsent(true);
        if (typeof body["imageBase64"] === "string") setPendingImage(body["imageBase64"]);
      } else {
        setError(err instanceof Error ? err.message : "Capture failed.");
      }
    } finally {
      setCapturing(false);
    }
  }

  async function allowConsent() {
    await api("/v1/profile", { method: "PUT", body: JSON.stringify({ aiConsent: true }) });
    if (pendingImage) await capture({ imageBase64: pendingImage });
    else setNeedsConsent(false);
  }

  if (isLoading) {
    return (
      <AppChrome>
        <p className="text-sm text-muted-foreground" role="status">Opening PressBuy…</p>
      </AppChrome>
    );
  }
  if (!user) {
    return (
      <AppChrome>
        <SignInPanel title="Orders" intro="Sign in to capture an item, compare landed totals, and follow each order." />
      </AppChrome>
    );
  }

  const live = orders
    .filter((order) => isLivePhase(order.phase))
    .sort((a, b) => phaseRank(a.phase) - phaseRank(b.phase));
  const past = orders.filter((order) => !isLivePhase(order.phase));

  function startLink(event?: { preventDefault: () => void }) {
    event?.preventDefault();
    const value = link.trim();
    if (!value.startsWith("https://")) {
      setError("Paste a full https product link.");
      return;
    }
    setLink("");
    void capture({ sourceURL: value, ocrBlocks: [] });
  }

  return (
    <AppChrome>
      <h1 className="text-3xl font-bold tracking-tight">Orders</h1>
      <section className="mt-5 rounded-[22px] border border-border bg-card p-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Capture an item</p>
        <p className="mt-1 font-semibold">Screenshot it, or paste a product link.</p>
        <form className="mt-4 flex flex-col gap-3 sm:flex-row" onSubmit={startLink}>
          <Input value={link} onChange={(event) => setLink(event.target.value)} placeholder="https://store.example/product" aria-label="Product link" />
          <Button type="submit" className="rounded-full bg-primary text-primary-foreground hover:bg-primary/90" disabled={capturing || link.trim() === ""}>
            {capturing ? "Starting…" : "Start"}
          </Button>
        </form>
        <label className="mt-3 inline-flex cursor-pointer rounded-full border border-border px-4 py-2 text-sm font-semibold">
          Choose a screenshot or photo
          <input
            type="file"
            accept="image/*"
            className="sr-only"
            disabled={capturing}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => {
                const result = typeof reader.result === "string" ? reader.result : "";
                const base64 = result.includes(",") ? result.slice(result.indexOf(",") + 1) : result;
                void capture({ imageBase64: base64, ocrBlocks: [{ text: file.name, x: 0, y: 0, width: 1, height: 0.1 }] });
              };
              reader.readAsDataURL(file);
              event.target.value = "";
            }}
          />
        </label>
        {capturing ? (
          <p className="mt-3 inline-flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" /> Capturing — finding this item…
          </p>
        ) : null}
      </section>

      {needsConsent ? (
        <section className="mt-5 rounded-[22px] border border-border bg-card p-5">
          <h2 className="text-xl font-bold">May PressBuy look at your screenshot?</h2>
          <p className="mt-2 text-sm text-muted-foreground">The image is sent only to identify the item. You can capture links without this consent.</p>
          <div className="mt-4 flex gap-3">
            <Button type="button" className="rounded-full" onClick={() => void allowConsent()}>Allow</Button>
            <Button type="button" variant="outline" className="rounded-full" onClick={() => { setNeedsConsent(false); setPendingImage(null); }}>Not now</Button>
          </div>
        </section>
      ) : null}

      {error ? <p className="mt-4 text-sm text-destructive" role="alert">{error}</p> : null}

      {loadingOrders ? <p className="mt-6 text-sm text-muted-foreground">Loading your orders…</p> : null}

      {!loadingOrders && orders.length === 0 ? (
        <section className="mt-6 rounded-[22px] border border-border bg-card p-5">
          <h2 className="text-lg font-bold">Nothing captured yet</h2>
          <p className="mt-2 text-sm text-muted-foreground">Paste a product link or choose a screenshot. PressBuy finds sellers and works out the true landed total.</p>
        </section>
      ) : null}

      {live.length > 0 ? (
        <section className="mt-6 space-y-3">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Live now</p>
          {live.map((order) => {
            const attention = order.phase === "needsAction" || order.phase === "undoWindow" || order.phase === "awaitingConfirm";
            const remaining = order.phase === "undoWindow" ? countdownLabel(order.undoDeadlineEpochSec, now) : null;
            return (
              <Link key={order.runID} to="/orders/$runID" params={{ runID: order.runID }} className={`block rounded-[28px] px-5 py-4 text-background ${attention ? "bg-foreground ring-2 ring-primary" : "bg-foreground"}`}>
                <span className="flex items-center gap-3">
                  <Monogram title={order.title} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{order.title}</span>
                    <span className="block truncate text-sm opacity-75">{order.statusLine || phaseLabel(order.phase, order.escalationKind)}</span>
                    {remaining ? <span className="block text-xs tabular-nums opacity-90">Undo {remaining}</span> : null}
                  </span>
                  <span className="text-right">
                    <span className="block font-semibold tabular-nums">{order.priceDisplay || (order.phase === "scanning" ? "Pricing…" : "—")}</span>
                    <span className="block text-[10px] font-bold tracking-wide">{phaseLabel(order.phase, order.escalationKind).toUpperCase()}</span>
                    {order.dryRun ? <span className="block text-[10px] font-bold tracking-wide opacity-70">DRY RUN</span> : null}
                  </span>
                </span>
              </Link>
            );
          })}
        </section>
      ) : null}

      {past.length > 0 ? (
        <section className="mt-6 space-y-3">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Past orders</p>
          {past.map((order) => (
            <Link key={order.runID} to="/orders/$runID" params={{ runID: order.runID }} className="block rounded-[22px] border border-border bg-card px-5 py-4">
              <span className="flex items-center gap-3">
                <Monogram title={order.title} muted />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{order.title}</span>
                  <span className="block truncate text-sm text-muted-foreground">{order.statusLine}</span>
                </span>
                <span className="text-right">
                  <span className="block font-semibold tabular-nums">{order.priceDisplay || "—"}</span>
                  <span className="text-xs uppercase tracking-wide text-muted-foreground">{phaseLabel(order.phase, order.escalationKind)}</span>
                </span>
              </span>
            </Link>
          ))}
        </section>
      ) : null}
    </AppChrome>
  );
}

function phaseRank(phase: string): number {
  if (phase === "needsAction" || phase === "undoWindow" || phase === "awaitingConfirm") return 0;
  if (phase === "scanning") return 1;
  return 2;
}

function Monogram({ title, muted = false }: { title: string; muted?: boolean }) {
  const letter = title.trim().charAt(0).toUpperCase() || "P";
  return (
    <span className={`flex size-11 shrink-0 items-center justify-center rounded-2xl text-base font-bold ${muted ? "bg-muted text-foreground" : "bg-white/15 text-background"}`}>
      {letter}
    </span>
  );
}
