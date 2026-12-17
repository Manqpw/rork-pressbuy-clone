import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { AppChrome, SignInPanel } from "@/components/AppChrome";
import { DeltaPill, PickCandidate, SectionLabel, Thumb, VendorMark, WhichOne, surface } from "@/components/press";
import { useAuth, getAccessToken } from "@/hooks/useAuth";
import { api, money, phaseLabel } from "@/lib/client";
import { checkoutLabel, countdownLabel, priceSourceLabel, quarantineLabel, regimeLabel, sellerTierLabel, warningLabel, regionCurrency } from "@/lib/labels";
import { BACKEND_URL } from "@/lib/backend";

export const Route = createFileRoute("/orders/$runID")({
  component: OrderDetailPage,
});

interface Offer {
  id: string;
  vendorName: string;
  bucket: string;
  landedTotalDisplay: string;
  deltaBadge: string;
  itemPriceDisplay: string;
  shippingDisplay: string;
  taxAndDutyDisplay: string;
  estimatedDelivery: string;
  inStock: boolean;
  isSelected: boolean;
  quarantineReasons: string[];
  warnings: string[];
  canonicalCheckoutUrl: string;
  affiliateOutboundUrl: string | null;
}

interface Detail {
  runID: string;
  phase: string;
  contentState?: { undoDeadline?: number };
  productTitle: string;
  brandName: string;
  priceDisplay: string;
  productImageURL: string | null;
  thumbnailFilename: string;
  selectedVendorName: string;
  selectedVendorTierLabel: string;
  maskedPaymentMethod: string;
  shippingDestinationSummary: string;
  canonicalGTIN14: string | null;
  currencyCode: string;
  carrierName: string | null;
  trackingNumber: string | null;
  estimatedDelivery: string | null;
  checkoutChannel: string;
  orderConfirmationNumber: string | null;
  dryRun: boolean;
  canModifyOrSwitchVendor: boolean;
  canConfirm: boolean;
  canCancelInPressBuy: boolean;
  cancellationPolicyNote: string;
  actionBanner: { kind: string; title: string; body: string; ctaLabel: string } | null;
  candidates: PickCandidate[];
  variations: Array<{ id: string; label: string; options: string[]; selectedOption: string | null }>;
  vendorComparisons: Offer[];
  timeline: Array<{ id: string; title: string; detail: string; state: string }>;
  loopholeWindow: { isPinnedActive: boolean; currentGeneration: number; nextRenewalAtEpochSec: number };
  walletOrder: { isEligible: boolean; signingConfigured: boolean };
  landedBreakdown: {
    currency: string;
    priceSourceUsed: string;
    taxRegimeApplied: string;
    warnings: string[];
    lines: Array<{ key: string; label: string; display: string }>;
    goodsFobMinor?: number;
    shippingMinor?: number;
    insuranceMinor?: number;
    customsDutyMinor?: number;
    taxMinor?: number;
    govFeesMinor?: number;
    carrierFeeMinor?: number;
  } | null;
  sealedSessionURL: string | null;
}

const groups: Array<{ bucket: string; title: string; note?: string }> = [
  { bucket: "domestic_authorized", title: "Authorised domestic" },
  { bucket: "domestic_3p", title: "Marketplace sellers", note: "Warranty and returns sit with that seller." },
  { bucket: "cross_border", title: "Cross-border imports" },
];

function OrderDetailPage() {
  const { runID } = Route.useParams();
  const navigate = useNavigate();
  const { user, isLoading } = useAuth();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [walletNote, setWalletNote] = useState<string | null>(null);
  const [quarantineOpen, setQuarantineOpen] = useState(false);
  const [legalOpen, setLegalOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await api<Detail>(`/v1/runs/${runID}/detail`);
      setDetail(next);
      setSelectedId((current) => current ?? next.candidates[0]?.id ?? null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "This order could not be loaded.");
    }
  }, [runID]);

  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  async function act(path: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      setDetail(await api<Detail>(path, { method: path.endsWith("/configuration") ? "PATCH" : "POST", body: body === undefined ? undefined : JSON.stringify(body) }));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "That action failed.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function addWallet() {
    if (!detail?.walletOrder.signingConfigured) {
      setWalletNote("Wallet signing is not configured yet, so the pass cannot be issued.");
      return;
    }
    setBusy(true);
    try {
      const token = await getAccessToken();
      const response = await fetch(`${BACKEND_URL}/v1/wallet/runs/${runID}/archive`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (response.status === 503) {
        setWalletNote("Wallet signing is not configured yet, so the pass cannot be issued.");
        return;
      }
      if (!response.ok) throw new Error("The Wallet order file could not be downloaded.");
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `${runID}.order`;
      anchor.click();
      URL.revokeObjectURL(href);
      setWalletNote("The signed .order file is staged — open or share it to add it to Wallet.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Wallet download failed.");
    } finally {
      setBusy(false);
    }
  }

  if (isLoading) return <AppChrome tabs={false}><p className="pt-8" role="status">Opening PressBuy…</p></AppChrome>;
  if (!user) return <AppChrome tabs={false}><SignInPanel title="Order" intro="Sign in to open this order." /></AppChrome>;

  if (!detail) {
    return (
      <AppChrome tabs={false}>
        <BackHeader />
        {error ? (
          <div className={`mt-4 p-5 ${surface}`}>
            <h1 className="text-xl font-bold">This order could not be loaded</h1>
            <p className="mt-2 text-sm text-muted-foreground">{error}</p>
            <button type="button" className="mt-4 rounded-full bg-[#eceae4] px-4 py-2 text-sm font-semibold" onClick={() => void load()}>Try again</button>
          </div>
        ) : (
          <p className="mt-6 text-sm text-muted-foreground" role="status">Loading this order…</p>
        )}
      </AppChrome>
    );
  }

  const quarantined = detail.vendorComparisons.filter((offer) => offer.bucket === "quarantined");
  const shot = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(`pressbuy:capture:${runID}`) : null;
  const money = regionCurrency(detail.currencyCode === "USD" ? "US" : detail.currencyCode === "GBP" ? "GB" : "AU");
  const choosing = detail.candidates.length > 1;
  const sticky = !choosing && (detail.canConfirm || detail.canCancelInPressBuy || detail.phase === "needsAction");
  const renews = countdownLabel(detail.loopholeWindow.nextRenewalAtEpochSec, now);
  const undo = countdownLabel(detail.contentState?.undoDeadline, now);

  return (
    <AppChrome tabs={false}>
      <div className={sticky ? "pb-40" : ""}>
        <BackHeader />
        {error ? <p className="mt-3 text-sm text-destructive" role="alert">{error}</p> : null}

        {choosing ? (
          <div className="mt-4">
            <WhichOne
              candidates={detail.candidates}
              imageSrc={shot}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onPrice={() => {
                if (!selectedId) return;
                void act(`/v1/runs/${runID}/select-candidate`, { candidateId: selectedId });
              }}
              onNone={() => {
                void act(`/v1/runs/${runID}/select-candidate`, { candidateId: null }).then((ok) => {
                  if (ok) void navigate({ to: "/" });
                });
              }}
              busy={busy}
              noneAmount={`${money.symbol}0.00`}
            />
          </div>
        ) : (
          <>
            <section className={`mt-4 flex gap-3 p-3 ${surface}`}>
              <Thumb src={detail.productImageURL} title={detail.productTitle} className="size-[92px] rounded-2xl text-2xl" />
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-bold tracking-[0.12em] text-muted-foreground">{eyebrow(detail)}</p>
                <p className="truncate text-[17px] font-bold leading-tight">{detail.productTitle}</p>
                <p className="truncate text-sm text-muted-foreground">
                  {detail.selectedVendorName || "Seller to be confirmed"}
                  {detail.selectedVendorTierLabel ? ` · ${sellerTierLabel(detail.selectedVendorTierLabel)}` : ""}
                </p>
                <p className="mt-1 text-[28px] font-bold leading-none tracking-tight tabular-nums">{detail.priceDisplay || "Pricing…"}</p>
                <p className="mt-1 text-sm text-muted-foreground">{priceNote(detail, undo)}</p>
                {detail.dryRun ? <p className="mt-1 text-xs font-semibold text-warning">Dry run — no merchant is contacted</p> : null}
              </div>
            </section>

            {detail.actionBanner && detail.phase === "needsAction" ? (
              <section className={`mt-3 p-4 ${surface}`}>
                <h2 className="font-bold">{detail.actionBanner.kind === "three_ds" ? "3DS verification required" : detail.actionBanner.title}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {detail.actionBanner.kind === "three_ds"
                    ? "Your bank needs a verification code."
                    : detail.actionBanner.body && detail.actionBanner.body !== detail.actionBanner.title
                      ? detail.actionBanner.body
                      : "Review this order before it continues."}
                </p>
                {detail.actionBanner.kind === "three_ds" ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {detail.sealedSessionURL ? (
                      <a className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-white" href={detail.sealedSessionURL} target="_blank" rel="noreferrer">Enter Code</a>
                    ) : (
                      <p className="text-sm text-muted-foreground">The bank verification link is not ready yet.</p>
                    )}
                    <button type="button" className="rounded-full bg-[#eceae4] px-4 py-2 text-sm font-semibold" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/reconcile`)}>I've finished — check status</button>
                  </div>
                ) : null}
              </section>
            ) : null}

            {detail.phase === "scanning" ? (
              <button type="button" className="mt-3 h-12 w-full rounded-full bg-primary font-semibold text-white disabled:opacity-60" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/resume`)}>Finish pricing</button>
            ) : null}

            <section className="mt-5">
              <SectionLabel>LANDED-COST BREAKDOWN</SectionLabel>
              {detail.landedBreakdown ? (
                <div className="mt-2 space-y-2.5 text-[15px]">
                  {breakdownLines(detail.landedBreakdown).map((line) => (
                    <Dotted key={line.key} label={line.label} value={line.display} />
                  ))}
                  {detail.estimatedDelivery ? <Dotted label="Arrives" value={detail.estimatedDelivery} /> : null}
                  <p className="pt-1 text-xs text-muted-foreground">{priceSourceLabel(detail.landedBreakdown.priceSourceUsed)} · {regimeLabel(detail.landedBreakdown.taxRegimeApplied)}</p>
                  {detail.landedBreakdown.warnings.map((warning) => <p key={warning} className="text-xs text-warning">{warningLabel(warning)}</p>)}
                </div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">No breakdown is available for this order yet.</p>
              )}
            </section>

            {detail.variations.map((axis) => (
              <section key={axis.id} className="mt-5">
                <SectionLabel>{axis.label.toUpperCase()}</SectionLabel>
                <div className="mt-2 flex flex-wrap gap-2">
                  {axis.options.map((option) => {
                    const selected = axis.selectedOption === option;
                    return (
                      <button
                        key={option}
                        type="button"
                        disabled={!detail.canModifyOrSwitchVendor || busy}
                        className={`h-10 rounded-full px-4 text-sm font-semibold ${selected ? "bg-primary text-white" : "bg-white text-foreground shadow-[0_4px_12px_rgba(40,30,10,0.05)]"}`}
                        onClick={() => void act(`/v1/runs/${runID}/configuration`, { variations: { [axis.id]: option } })}
                      >
                        {option}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}

            <div className="mt-5 space-y-4">
              {groups.map((group) => {
                const offers = detail.vendorComparisons.filter((offer) => offer.bucket === group.bucket);
                if (offers.length === 0) return null;
                return (
                  <section key={group.bucket}>
                    <SectionLabel>{group.title.toUpperCase()}</SectionLabel>
                    {group.note ? <p className="mt-1 text-xs text-muted-foreground">{group.note}</p> : null}
                    <ul className="mt-2 space-y-2">
                      {offers.map((offer) => (
                        <OfferRow key={offer.id} offer={offer} canSelect={detail.canModifyOrSwitchVendor} busy={busy} onSelect={() => void act(`/v1/runs/${runID}/configuration`, { selectedOfferId: offer.id })} />
                      ))}
                    </ul>
                  </section>
                );
              })}
              <button type="button" className={`flex w-full items-center justify-between px-4 py-3.5 text-left ${surface}`} onClick={() => setQuarantineOpen((open) => !open)}>
                <span className="font-semibold">Quarantined listings ({quarantined.length})</span>
                <ChevronRight className={`size-4 text-[#b7b1a6] transition ${quarantineOpen ? "rotate-90" : ""}`} />
              </button>
              {quarantineOpen ? (
                <ul className="space-y-2">
                  {quarantined.length === 0 ? <li className="text-sm text-muted-foreground">Nothing was excluded.</li> : null}
                  {quarantined.map((offer) => (
                    <OfferRow key={offer.id} offer={offer} canSelect={false} busy={busy} onSelect={() => undefined} />
                  ))}
                </ul>
              ) : null}
            </div>

            <Link to="/pay" className={`mt-3 flex items-center gap-3 px-4 py-3.5 ${surface}`}>
              <span className="min-w-0 flex-1 truncate text-sm">{[detail.maskedPaymentMethod, detail.shippingDestinationSummary].filter(Boolean).join(" · ") || "Add a card and a delivery address"}</span>
              <ChevronRight className="size-4 shrink-0 text-[#b7b1a6]" />
            </Link>

            <section className="mt-6 space-y-3">
              <SectionLabel>MORE ON THIS ORDER</SectionLabel>
              {detail.orderConfirmationNumber ? <p className="text-sm">Order {detail.orderConfirmationNumber}</p> : null}
              {detail.canonicalGTIN14 ? <p className="text-sm text-muted-foreground">Barcode {detail.canonicalGTIN14}</p> : null}
              {detail.carrierName || detail.trackingNumber ? (
                <p className="text-sm text-muted-foreground">{[detail.carrierName, detail.trackingNumber].filter(Boolean).join(" · ")}</p>
              ) : null}
              <p className="text-sm text-muted-foreground">Checkout: {checkoutLabel(detail.checkoutChannel)}</p>
              <div className={`p-4 ${surface}`}>
                <p className="text-sm font-semibold">7h 50m live tracking · #{detail.loopholeWindow.currentGeneration}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {detail.loopholeWindow.isPinnedActive
                    ? `The island session renews every 7 hours 50 minutes.${renews ? ` Next renewal ${renews}.` : ""}`
                    : "Live tracking is paused. Apple Wallet tracking still updates."}
                </p>
                <button type="button" className="mt-3 rounded-full bg-[#eceae4] px-4 py-2 text-sm font-semibold" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/live-window`, { enabled: !detail.loopholeWindow.isPinnedActive })}>
                  {detail.loopholeWindow.isPinnedActive ? "Pause live tracking" : "Resume live tracking"}
                </button>
              </div>
              <div className={`p-4 ${surface}`}>
                <p className="text-sm font-semibold">Apple Wallet</p>
                {detail.walletOrder.isEligible ? (
                  <>
                    <p className="mt-1 text-sm text-muted-foreground">Track this order in Apple Wallet.</p>
                    <button type="button" className="mt-3 rounded-full bg-[#eceae4] px-4 py-2 text-sm font-semibold" disabled={busy} onClick={() => void addWallet()}>Add to Apple Wallet</button>
                    {walletNote ? <p className="mt-2 text-sm text-muted-foreground">{walletNote}</p> : null}
                  </>
                ) : (
                  <p className="mt-1 text-sm text-muted-foreground">Available once this order is purchased.</p>
                )}
              </div>
              {detail.timeline.length > 0 ? (
                <ol className="space-y-3">
                  {detail.timeline.map((event) => (
                    <li key={event.id} className="flex gap-3">
                      <span className={`mt-1.5 size-2 shrink-0 rounded-full ${event.state === "warning" ? "bg-warning" : event.state === "cancelled" ? "bg-muted-foreground" : event.state === "current" ? "bg-foreground" : "bg-success"}`} />
                      <span>
                        <span className="block text-sm font-semibold">{event.title}</span>
                        <span className="block text-sm text-muted-foreground">{event.detail}</span>
                      </span>
                    </li>
                  ))}
                </ol>
              ) : null}
              {detail.dryRun ? (
                <div className={`p-4 ${surface}`}>
                  <p className="text-sm font-semibold">Dry-run simulation</p>
                  <p className="mt-1 text-sm text-muted-foreground">Drive this simulated order. No merchant is contacted.</p>
                  {detail.phase === "delivered" || detail.phase === "cancelled" ? (
                    <p className="mt-2 text-sm text-muted-foreground">This order has finished.</p>
                  ) : (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {([
                        ["three_ds", "3DS"],
                        ["price_drift", "Price drift"],
                        ["shipped", "Shipped"],
                        ["delivered", "Delivered"],
                        ["rotate", "Rotate window"],
                      ] as const).map(([event, label]) => (
                        <button key={event} type="button" className="rounded-full bg-[#eceae4] px-3 py-1.5 text-sm font-semibold" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/simulate`, { event })}>{label}</button>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
              <button type="button" className="text-sm font-semibold underline underline-offset-4" onClick={() => setLegalOpen((open) => !open)}>Purchase terms and fine print</button>
              {legalOpen ? (
                <div className="space-y-2 text-sm text-muted-foreground">
                  <p>By confirming, you authorise PressBuy to submit this order as your software agent using your pre-approved payment credential.</p>
                  <p>Cancellation after merchant submission is not guaranteed.</p>
                  <p>Landed totals include estimated GST/VAT, duty, and statutory border fees.</p>
                  <p>3D Secure verification stays with your bank. PressBuy never sees card numbers or codes.</p>
                  <p>The store you buy from is the merchant of record.</p>
                </div>
              ) : null}
            </section>
          </>
        )}
      </div>

      {sticky ? (
        <div className="fixed bottom-0 left-1/2 z-20 w-full max-w-[440px] -translate-x-1/2 bg-gradient-to-t from-[#f3f0ea] via-[#f3f0ea] to-transparent px-4 pb-4 pt-8">
          {confirmCancel ? (
            <div className={`mb-3 p-4 ${surface}`}>
              <p className="text-sm">{detail.cancellationPolicyNote}</p>
              <div className="mt-3 flex gap-2">
                <button type="button" className="h-11 flex-1 rounded-full bg-foreground text-sm font-semibold text-white" disabled={busy} onClick={() => { setConfirmCancel(false); void act(`/v1/runs/${runID}/cancel`); }}>Cancel order</button>
                <button type="button" className="h-11 flex-1 rounded-full bg-[#eceae4] text-sm font-semibold" onClick={() => setConfirmCancel(false)}>Keep order</button>
              </div>
            </div>
          ) : null}
          {detail.canConfirm ? (
            <button type="button" className="h-12 w-full rounded-full bg-primary text-base font-semibold text-white disabled:opacity-60" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/confirm`)}>
              Confirm Buy · {detail.priceDisplay}
            </button>
          ) : null}
          {detail.phase === "needsAction" && (detail.actionBanner?.kind === "price_drift" || detail.actionBanner?.kind === "spending_limit") ? (
            <button type="button" className="h-12 w-full rounded-full bg-primary text-base font-semibold text-white disabled:opacity-60" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/approve`)}>
              Approve updated total
            </button>
          ) : null}
          {detail.canCancelInPressBuy && !confirmCancel ? (
            <button type="button" className="mt-2 h-12 w-full rounded-full border border-[#ddd6cb] bg-white text-base font-semibold" disabled={busy} onClick={() => setConfirmCancel(true)}>
              {detail.phase === "undoWindow" ? "Undo order" : "Cancel order"}
            </button>
          ) : null}
        </div>
      ) : null}
    </AppChrome>
  );
}

function BackHeader() {
  return (
    <div className="flex items-center gap-1 pt-3">
      <Link to="/" aria-label="Back to orders" className="flex size-9 items-center justify-center rounded-full">
        <ChevronLeft className="size-6" />
      </Link>
      <h1 className="text-[17px] font-bold">Order detail</h1>
    </div>
  );
}

function breakdownLines(breakdown: NonNullable<Detail["landedBreakdown"]>): Array<{ key: string; label: string; display: string }> {
  if (breakdown.lines.length > 0) return breakdown.lines;
  const rows: Array<[string, string, number | undefined]> = [
    ["goods", "Goods", breakdown.goodsFobMinor],
    ["shipping", "Shipping", breakdown.shippingMinor],
    ["insurance", "Insurance", breakdown.insuranceMinor],
    ["duty", "Duty", breakdown.customsDutyMinor],
    ["tax", "Tax", breakdown.taxMinor],
    ["fees", "Border fees", breakdown.govFeesMinor],
    ["carrier", "Carrier fee", breakdown.carrierFeeMinor],
  ];
  return rows
    .filter((row): row is [string, string, number] => typeof row[2] === "number")
    .map(([key, label, amount]) => ({ key, label, display: money(amount, breakdown.currency) }));
}

function Dotted({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span>{label}</span>
      <span className="mb-1 flex-1 border-b border-dotted border-[#ddd6cb]" />
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function OfferRow({ offer, canSelect, busy, onSelect }: { offer: Offer; canSelect: boolean; busy: boolean; onSelect: () => void }) {
  const storeUrl = offer.affiliateOutboundUrl || offer.canonicalCheckoutUrl;
  const note = !offer.inStock
    ? "Out of stock"
    : offer.warnings[0]
      ? warningLabel(offer.warnings[0])
      : offer.quarantineReasons[0]
        ? quarantineLabel(offer.quarantineReasons[0])
        : offer.estimatedDelivery;
  const amounts = [offer.itemPriceDisplay, offer.shippingDisplay ? `Ship ${offer.shippingDisplay}` : "", offer.taxAndDutyDisplay ? `Tax ${offer.taxAndDutyDisplay}` : ""].filter(Boolean).join(" · ");
  const selectable = canSelect && !offer.isSelected && offer.bucket !== "quarantined";
  return (
    <li className={`flex items-center gap-3 px-3 py-2.5 ${offer.isSelected ? "rounded-2xl bg-[#fff1ea]" : ""}`}>
      <button type="button" disabled={!selectable || busy} onClick={onSelect} className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default">
        <VendorMark name={offer.vendorName} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{offer.vendorName}</span>
          {note ? <span className="block truncate text-xs text-muted-foreground">{note}</span> : null}
          {amounts ? <span className="block truncate text-xs text-muted-foreground">{amounts}</span> : null}
        </span>
        <span className="shrink-0 text-right font-semibold tabular-nums">{offer.landedTotalDisplay}</span>
      </button>
      {storeUrl.startsWith("https://") ? (
        <a className="shrink-0 text-xs font-semibold text-primary" href={storeUrl} target="_blank" rel="noreferrer">Store</a>
      ) : null}
      <DeltaPill badge={offer.deltaBadge} />
    </li>
  );
}

function eyebrow(detail: Detail): string {
  if (detail.phase === "needsAction") return phaseLabel(detail.phase, detail.actionBanner?.kind).toUpperCase();
  const labels: Record<string, string> = {
    awaitingConfirm: "AWAITING CONFIRM",
    undoWindow: "UNDO WINDOW",
    scanning: "PRICING",
    ordering: "ORDERING",
    purchased: "PURCHASED",
    shipped: "SHIPPED",
    delivered: "DELIVERED",
    cancelled: "CANCELLED",
    failed: "FAILED",
  };
  return labels[detail.phase] ?? phaseLabel(detail.phase).toUpperCase();
}

function priceNote(detail: Detail, undo: string | null): string {
  if (detail.phase === "undoWindow" && undo) return `Undo closes in ${undo}`;
  if (detail.phase === "cancelled") return "Nothing was charged.";
  if (detail.phase === "scanning") return "Working out the landed total.";
  if (detail.phase === "shipped") return [detail.carrierName, detail.estimatedDelivery ? `Arrives ${detail.estimatedDelivery}` : null].filter(Boolean).join(" · ") || "On the way.";
  if (detail.priceDisplay) return "Landed. Nothing more to pay.";
  return "The landed total appears once pricing finishes.";
}
