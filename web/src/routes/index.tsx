import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, CreditCard, Globe, Package, Plus, Share, Truck, Zap } from "lucide-react";
import { AppChrome, SignInPanel } from "@/components/AppChrome";
import { PickCandidate, SectionLabel, Thumb, WhichOne, surface } from "@/components/press";
import { useAuth } from "@/hooks/useAuth";
import { api, isLivePhase, phaseLabel } from "@/lib/client";
import { countdownLabel, countryLabel, regionCurrency } from "@/lib/labels";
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
  thumbnailFilename: string;
  productImageURL: string | null;
  dryRun: boolean;
  escalationKind: string | null;
  undoDeadlineEpochSec: number | null;
  createdAtEpochSec: number;
  livePinningEnabled: boolean;
  chainGeneration: number;
  chainWindowEndsAtEpochSec: number | null;
}

interface Profile {
  countryCode: string;
  currencyCode: string;
  autoBuyUndoMaxMinor: number;
  maskedPaymentSummary: string;
  shippingSummary: string;
  dryRunCheckout: boolean;
}

type Filter = "all" | "transit" | "done";

function shotKey(runID: string) {
  return `pressbuy:capture:${runID}`;
}

function OrdersPage() {
  const { user, isLoading } = useAuth();
  const navigate = useNavigate();
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [link, setLink] = useState("");
  const [capturing, setCapturing] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [needsConsent, setNeedsConsent] = useState(false);
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [pendingMime, setPendingMime] = useState("image/jpeg");
  const loadGen = useRef(0);
  const holdPick = useRef<string | null>(null);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [pick, setPick] = useState<{ runID: string; candidates: PickCandidate[] } | null>(null);
  const [pickHidden, setPickHidden] = useState<string | null>(() => {
    if (typeof sessionStorage === "undefined") return null;
    return sessionStorage.getItem("pressbuy:pick-hidden");
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pickBusy, setPickBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(async () => {
    const gen = ++loadGen.current;
    let ordersOk = false;
    try {
      const data = await api<{ orders: OrderSummary[] }>("/v1/runs");
      if (gen !== loadGen.current) return;
      setOrders(data.orders);
      ordersOk = true;
      setError(null);
      const target = data.orders.find((order) => order.phase === "needsAction" && order.escalationKind === "disambiguate");
      if (holdPick.current) {
        if (target?.runID === holdPick.current) holdPick.current = null;
      } else if (target && target.runID !== pickHidden) {
        const detail = await api<{ candidates: PickCandidate[] }>(`/v1/runs/${target.runID}/detail`);
        if (gen !== loadGen.current) return;
        if (detail.candidates.length > 1) {
          setPick({ runID: target.runID, candidates: detail.candidates });
          setSelectedId((current) => current && detail.candidates.some((item) => item.id === current) ? current : detail.candidates[0]?.id ?? null);
        } else {
          setPick(null);
        }
      } else if (!target) {
        setPick(null);
      }
    } catch (err) {
      if (gen !== loadGen.current) return;
      setError(err instanceof Error ? err.message : "Orders could not be loaded.");
    }
    try {
      const nextProfile = await api<Profile>("/v1/profile");
      if (gen !== loadGen.current) return;
      setProfile(nextProfile);
    } catch (err) {
      if (gen !== loadGen.current) return;
      const message = err instanceof Error ? err.message : "Your defaults could not be loaded.";
      if (!ordersOk) setError(message);
      else setError(message);
    } finally {
      if (gen === loadGen.current) setLoadingOrders(false);
    }
  }, [pickHidden]);

  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  useEffect(() => {
    const open = captureOpen || (pick !== null && pick.runID !== pickHidden);
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [captureOpen, pick, pickHidden]);

  async function capture(body: Record<string, unknown>, imageMime = "image/jpeg") {
    setCapturing(true);
    setError(null);
    const runID = `run_${crypto.randomUUID()}`;
    try {
      const created = await api<{ runID: string; candidates: PickCandidate[] }>("/v1/captures", {
        method: "POST",
        body: JSON.stringify({
          runID,
          triggerSource: "in_app",
          thumbnailFilename: "capture.jpg",
          ...body,
        }),
      });
      if (typeof body["imageBase64"] === "string") {
        const mime = /^image\/[a-z0-9.+-]+$/i.test(imageMime) ? imageMime : "image/jpeg";
        try {
          sessionStorage.setItem(shotKey(created.runID), `data:${mime};base64,${body["imageBase64"]}`);
        } catch {
          // The run is already saved. The which-one sheet can open without the screenshot.
        }
      }
      setNeedsConsent(false);
      setPendingImage(null);
      setCaptureOpen(false);
      setPickHidden(null);
      if (created.candidates.length > 1) {
        sessionStorage.removeItem("pressbuy:pick-hidden");
        holdPick.current = created.runID;
        const choice = created.candidates.find((item) => item.goodsClassification !== "digital_in_app_content") ?? created.candidates[0];
        setPick({ runID: created.runID, candidates: created.candidates });
        setSelectedId(choice?.id ?? null);
        await load();
        setPick({ runID: created.runID, candidates: created.candidates });
        setSelectedId(choice?.id ?? null);
        return;
      }
      await navigate({ to: "/orders/$runID", params: { runID: created.runID } });
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "consent_required") {
        setNeedsConsent(true);
        if (typeof body["imageBase64"] === "string") {
          setPendingImage(body["imageBase64"]);
          setPendingMime(imageMime);
        }
      } else {
        setError(err instanceof Error ? err.message : "Capture failed.");
      }
    } finally {
      setCapturing(false);
    }
  }

  async function allowConsent() {
    await api("/v1/profile", { method: "PUT", body: JSON.stringify({ aiConsent: true }) });
    if (pendingImage) await capture({ imageBase64: pendingImage }, pendingMime);
    else setNeedsConsent(false);
  }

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

  function readFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const base64 = result.includes(",") ? result.slice(result.indexOf(",") + 1) : result;
      void capture({ imageBase64: base64, ocrBlocks: [{ text: file.name, x: 0.08, y: 0.12, width: 0.84, height: 0.7 }] }, file.type || "image/jpeg");
    };
    reader.readAsDataURL(file);
  }

  async function share() {
    const top = orders.find((order) => isLivePhase(order.phase)) ?? orders[0];
    const url = top ? `${window.location.origin}/orders/${top.runID}` : window.location.origin;
    const text = top ? `${top.title}${top.priceDisplay ? ` · ${top.priceDisplay}` : ""}` : "PressBuy";
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "PressBuy", text, url });
        return;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setShareNote("Link copied.");
    } catch {
      setShareNote(url);
    }
  }

  async function pricePicked() {
    if (!pick || !selectedId) return;
    setPickBusy(true);
    setError(null);
    try {
      await api(`/v1/runs/${pick.runID}/select-candidate`, { method: "POST", body: JSON.stringify({ candidateId: selectedId }) });
      const runID = pick.runID;
      setPick(null);
      await navigate({ to: "/orders/$runID", params: { runID } });
    } catch (err) {
      setError(err instanceof Error ? err.message : "That item could not be priced.");
    } finally {
      setPickBusy(false);
    }
  }

  async function noneOfThese() {
    if (!pick) return;
    setPickBusy(true);
    try {
      await api(`/v1/runs/${pick.runID}/select-candidate`, { method: "POST", body: JSON.stringify({ candidateId: null }) });
      setPick(null);
      setPickHidden(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That capture could not be dismissed.");
    } finally {
      setPickBusy(false);
    }
  }

  if (isLoading) {
    return (
      <AppChrome title="Orders">
        <p className="text-sm text-muted-foreground" role="status">Opening PressBuy…</p>
      </AppChrome>
    );
  }
  if (!user) {
    return (
      <AppChrome tabs={false}>
        <SignInPanel title="Orders" intro="Sign in to capture an item, compare landed totals, and follow each order." />
      </AppChrome>
    );
  }

  const money = regionCurrency(profile?.countryCode ?? "AU");
  const island = orders.find((order) => order.phase === "shipped")
    ?? orders.find((order) => order.livePinningEnabled && (order.phase === "purchased" || order.phase === "ordering"));
  const needsYou = orders.filter((order) => order.runID !== island?.runID && order.phase === "needsAction");
  const action = needsYou.find((order) => order.escalationKind !== "disambiguate")
    ?? needsYou[0]
    ?? orders.find((order) => order.runID !== island?.runID && (order.phase === "undoWindow" || order.phase === "awaitingConfirm"));
  const transit = orders.filter((order) => ["purchased", "shipped", "ordering"].includes(order.phase));
  const done = orders.filter((order) => ["delivered", "cancelled", "failed"].includes(order.phase));
  const recent = orders.filter((order) => order.runID !== island?.runID && order.runID !== action?.runID);
  const listed = filter === "transit" ? transit : filter === "done" ? done : recent;
  const sheetOpen = pick !== null && pick.runID !== pickHidden;
  const shot = pick && typeof sessionStorage !== "undefined" ? sessionStorage.getItem(shotKey(pick.runID)) : null;

  return (
    <AppChrome
      title="Orders"
      accessory={
        <div className="flex gap-2">
          <button type="button" aria-label="New capture" onClick={() => { setError(null); setCaptureOpen(true); }} className="flex size-10 items-center justify-center rounded-full bg-white shadow-[0_6px_16px_rgba(40,30,10,0.08)]">
            <Plus className="size-5" />
          </button>
          <button type="button" aria-label="Share" onClick={() => void share()} className="flex size-10 items-center justify-center rounded-full bg-white shadow-[0_6px_16px_rgba(40,30,10,0.08)]">
            <Share className="size-4" />
          </button>
        </div>
      }
    >
      <div className="flex rounded-full bg-[#eceae4] p-1" role="tablist" aria-label="Order filter">
        {([
          ["all", "All"],
          ["transit", "In Transit"],
          ["done", "Completed"],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={filter === id}
            className={`flex-1 rounded-full py-2 text-sm font-semibold ${filter === id ? "bg-white shadow-sm" : "text-[#6f6a62]"}`}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {shareNote ? <p className="mt-2 text-center text-xs text-muted-foreground">{shareNote}</p> : null}
      {error ? <p className="mt-3 text-sm text-destructive" role="alert">{error}</p> : null}
      {loadingOrders ? <p className="mt-4 text-sm text-muted-foreground">Loading your orders…</p> : null}

      {!loadingOrders && orders.length === 0 ? (
        <section className={`mt-4 px-4 py-5 ${surface}`}>
          <h2 className="font-bold">Nothing captured yet</h2>
          <p className="mt-1 text-sm text-muted-foreground">Use + to paste a product link or choose a photo. PressBuy works out the true landed total.</p>
        </section>
      ) : null}

      {filter === "all" && island ? (
        <Link to="/orders/$runID" params={{ runID: island.runID }} className="mt-4 block rounded-[22px] bg-black p-3 text-white">
          <span className="flex gap-3">
            <Thumb src={island.productImageURL} title={island.title} className="size-[72px] rounded-2xl text-lg" />
            <span className="min-w-0 flex-1">
              <span className="block text-[10px] font-bold tracking-[0.14em] text-white/70">LIVE ON YOUR ISLAND</span>
              <span className="mt-0.5 block truncate text-lg font-bold">{island.title}</span>
              <span className="mt-0.5 block truncate text-sm text-white/70">{islandStatus(island)}</span>
            </span>
          </span>
          <span className="mt-3 flex items-center gap-2 border-t border-white/15 pt-2.5 text-xs font-semibold">
            <Truck className="size-3.5" />
            <span>7H50M · #{island.chainGeneration || 1}</span>
            <span className="mx-1 h-3 w-px bg-white/25" />
            <span>{countdownLabel(island.chainWindowEndsAtEpochSec, now) ? `Renews ${countdownLabel(island.chainWindowEndsAtEpochSec, now)}` : "Live tracking"}</span>
          </span>
        </Link>
      ) : null}

      {filter === "all" && action ? (
        <Link
          to="/orders/$runID"
          params={{ runID: action.runID }}
          className={`mt-3 flex items-center gap-3 p-3 ${surface}`}
          onClick={(event) => {
            if (action.escalationKind === "disambiguate") {
              event.preventDefault();
              sessionStorage.removeItem("pressbuy:pick-hidden");
              setPickHidden(null);
            }
          }}
        >
          <Thumb src={action.productImageURL} title={action.title} className="size-14 rounded-2xl" />
          <span className="min-w-0 flex-1">
            <span className="block text-[10px] font-bold tracking-[0.12em] text-[#c47b12]">{actionBadge(action)}</span>
            <span className="block truncate font-semibold">{displayTitle(action)}</span>
            {action.priceDisplay ? <span className="block text-sm font-semibold tabular-nums">{action.priceDisplay}</span> : null}
            <span className="line-clamp-2 text-sm text-muted-foreground">
              {action.escalationKind === "three_ds"
                ? "Your bank needs a verification code."
                : action.phase === "undoWindow" && countdownLabel(action.undoDeadlineEpochSec, now)
                  ? `Undo closes in ${countdownLabel(action.undoDeadlineEpochSec, now)}`
                  : action.statusLine || phaseLabel(action.phase, action.escalationKind)}
            </span>
          </span>
          <span className="shrink-0 rounded-full border border-[#e4dfd6] bg-white px-3 py-2 text-sm font-semibold">
            {action.escalationKind === "three_ds" ? "Enter Code" : action.phase === "undoWindow" ? "Undo" : action.escalationKind === "disambiguate" ? "Choose" : "Review"}
          </span>
        </Link>
      ) : null}

      {(filter !== "all" || listed.length > 0) && !loadingOrders ? (
        <section className="mt-5">
          <SectionLabel>{filter === "all" ? "RECENT" : filter === "transit" ? "IN TRANSIT" : "COMPLETED"}</SectionLabel>
          {listed.length === 0 ? (
            <p className={`mt-2 px-4 py-4 text-sm text-muted-foreground ${surface}`}>Nothing in this list.</p>
          ) : (
            <ul className={`mt-2 divide-y divide-[#f0ece4] px-2 ${surface}`}>
              {listed.map((order) => (
                <li key={order.runID}>
                  <Link to="/orders/$runID" params={{ runID: order.runID }} className="flex items-center gap-3 px-2 py-3">
                    <Thumb src={order.productImageURL} title={displayTitle(order)} className="size-12 rounded-xl" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{displayTitle(order)}</span>
                      <span className="block truncate text-sm text-muted-foreground">{recentLine(order, `${money.symbol}0.00`)}</span>
                    </span>
                    <ChevronRight className="size-4 text-[#b7b1a6]" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {filter === "all" && profile ? (
        <section className="mt-5">
          <SectionLabel>DEFAULTS</SectionLabel>
          <ul className={`mt-2 divide-y divide-[#f0ece4] px-3 ${surface}`}>
            <DefaultRow to="/setup" icon={<Globe className="size-4" />} label="Region" value={`${countryLabel(profile.countryCode)} · ${profile.currencyCode}`} />
            <DefaultRow to="/pay" icon={<CreditCard className="size-4" />} label="Card" value={profile.maskedPaymentSummary || "Add a card"} />
            <DefaultRow to="/pay" icon={<Package className="size-4" />} label="Ship to" value={profile.shippingSummary || "Add an address"} />
            <DefaultRow to="/setup" icon={<Zap className="size-4" />} label="Auto-buy under" value={`${money.symbol}${(profile.autoBuyUndoMaxMinor / 100).toFixed(2)}`} />
          </ul>
        </section>
      ) : null}

      {sheetOpen && pick ? (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/35" role="presentation" onClick={() => { sessionStorage.setItem("pressbuy:pick-hidden", pick.runID); setPickHidden(pick.runID); }}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="which-one-title"
            className="max-h-[92dvh] w-full max-w-[440px] overflow-y-auto rounded-t-[28px] bg-[#f7f4ef] px-4 pb-8 pt-3 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-black/10" />
            <WhichOne
              candidates={pick.candidates}
              imageSrc={shot}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onPrice={() => void pricePicked()}
              onNone={() => void noneOfThese()}
              busy={pickBusy}
              noneAmount={`${money.symbol}0.00`}
            />
          </div>
        </div>
      ) : null}

      {captureOpen ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/35" onClick={() => setCaptureOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="New capture"
            className="w-full max-w-[440px] rounded-t-[28px] bg-[#f7f4ef] px-4 pb-8 pt-3"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-black/10" />
            <h2 className="text-[28px] font-bold tracking-tight">New capture</h2>
            <p className="mt-1 text-sm text-muted-foreground">Paste a product link, or choose a photo of the item.</p>
            <form className="mt-4 space-y-3" onSubmit={startLink}>
              <input
                value={link}
                onChange={(event) => setLink(event.target.value)}
                placeholder="https://store.example/product"
                aria-label="Product link"
                className="h-12 w-full rounded-2xl border border-[#e6e1d6] bg-white px-4"
              />
              <button type="submit" disabled={capturing || link.trim() === ""} className="h-12 w-full rounded-full bg-primary font-semibold text-white disabled:opacity-60">
                {capturing ? "Starting…" : "Price this link"}
              </button>
            </form>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <label className={`flex h-24 cursor-pointer flex-col items-center justify-center gap-1 text-sm font-semibold ${surface}`}>
                Photo
                <input type="file" accept="image/*" className="sr-only" disabled={capturing} onChange={(event) => { const file = event.target.files?.[0]; if (file) readFile(file); event.target.value = ""; }} />
              </label>
              <label className={`flex h-24 cursor-pointer flex-col items-center justify-center gap-1 text-sm font-semibold ${surface}`}>
                Camera
                <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={capturing} onChange={(event) => { const file = event.target.files?.[0]; if (file) readFile(file); event.target.value = ""; }} />
              </label>
            </div>
            {needsConsent ? (
              <div className={`mt-3 p-4 ${surface}`}>
                <p className="font-semibold">May PressBuy look at your screenshot?</p>
                <p className="mt-1 text-sm text-muted-foreground">The image is sent only to identify the item. Links do not need this.</p>
                <div className="mt-3 flex gap-2">
                  <button type="button" className="h-10 flex-1 rounded-full bg-primary text-sm font-semibold text-white" onClick={() => void allowConsent()}>Allow</button>
                  <button type="button" className="h-10 flex-1 rounded-full bg-[#eceae4] text-sm font-semibold" onClick={() => { setNeedsConsent(false); setPendingImage(null); }}>Not now</button>
                </div>
              </div>
            ) : null}
            {capturing ? <p className="mt-3 text-sm text-muted-foreground" role="status">Capturing — finding this item…</p> : null}
          </div>
        </div>
      ) : null}
    </AppChrome>
  );
}

function DefaultRow({ to, icon, label, value }: { to: "/setup" | "/pay"; icon: React.ReactNode; label: string; value: string }) {
  return (
    <li>
      <Link to={to} className="flex items-center gap-3 py-3.5">
        <span className="text-[#6f6a62]">{icon}</span>
        <span className="w-28 shrink-0 font-medium">{label}</span>
        <span className="min-w-0 flex-1 truncate text-right text-sm text-muted-foreground">{value}</span>
        <ChevronRight className="size-4 text-[#b7b1a6]" />
      </Link>
    </li>
  );
}

function actionBadge(order: OrderSummary): string {
  if (order.escalationKind === "three_ds") return "3DS AUTH";
  if (order.escalationKind === "price_drift") return "PRICE CHANGED";
  if (order.escalationKind === "spending_limit") return "SPENDING LIMIT";
  if (order.escalationKind === "disambiguate") return "WHICH ONE";
  if (order.phase === "undoWindow") return "UNDO";
  if (order.phase === "awaitingConfirm") return "CONFIRM";
  return phaseLabel(order.phase, order.escalationKind).toUpperCase();
}

function displayTitle(order: OrderSummary): string {
  if (order.escalationKind === "disambiguate" && order.phase === "needsAction") return "Which item?";
  if (!/^Offline match for\s+/i.test(order.title)) return order.title;
  const stripped = order.title.replace(/^Offline match for\s+/i, "");
  return stripped.split(/\s+and\s+/i)[0] ?? stripped;
}

function islandStatus(order: OrderSummary): string {
  if (order.statusLine && !["Shipped", "Purchased", "Delivered"].includes(order.statusLine)) return order.statusLine;
  const seller = order.vendorName && order.vendorName !== "PressBuy" ? order.vendorName : "";
  return [phaseLabel(order.phase, order.escalationKind), seller].filter(Boolean).join(" · ");
}

function recentLine(order: OrderSummary, zero: string): string {
  const phase = phaseLabel(order.phase, order.escalationKind);
  const seller = order.vendorName && order.vendorName !== "PressBuy" ? ` · ${order.vendorName}` : "";
  const price = order.priceDisplay ? ` ${order.priceDisplay}` : "";
  if (order.phase === "cancelled") return `Cancelled · ${order.priceDisplay || `${zero} charged`}`;
  return `${phase}${seller}${price}`.trim();
}
