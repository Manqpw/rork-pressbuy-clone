import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AppChrome, SignInPanel } from "@/components/AppChrome";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { api, phaseLabel } from "@/lib/client";
import { checkoutLabel, countdownLabel, priceSourceLabel, quarantineLabel, regimeLabel, sellerTierLabel, warningLabel } from "@/lib/labels";
import { BACKEND_URL } from "@/lib/backend";
import { getAccessToken } from "@/hooks/useAuth";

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
  selectedVendorName: string;
  selectedVendorTierLabel: string;
  maskedPaymentMethod: string;
  shippingDestinationSummary: string;
  canonicalGTIN14: string | null;
  normalizedBaseMPN: string | null;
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
  candidates: Array<{ id: string; index: number; title: string; goodsClassification: string; fromPriceDisplay: string | null }>;
  variations: Array<{ id: string; label: string; options: string[]; selectedOption: string | null }>;
  vendorComparisons: Offer[];
  timeline: Array<{ id: string; title: string; detail: string; state: string; timestampISO8601: string | null }>;
  loopholeWindow: { isPinnedActive: boolean; currentGeneration: number; nextRenewalAtEpochSec: number };
  walletOrder: { isEligible: boolean; signingConfigured: boolean };
  landedBreakdown: {
    currency: string;
    goodsFobMinor: number;
    shippingMinor: number;
    insuranceMinor: number;
    customsDutyMinor: number;
    taxMinor: number;
    govFeesMinor: number;
    carrierFeeMinor: number;
    landedTotalEstimatedMinor: number;
    priceSourceUsed: string;
    taxRegimeApplied: string;
    warnings: string[];
    lines: Array<{ key: string; label: string; display: string }>;
  } | null;
  sealedSessionURL: string | null;
}

const groups: Array<{ bucket: string; title: string; note?: string }> = [
  { bucket: "domestic_authorized", title: "Authorised domestic stockists" },
  { bucket: "domestic_3p", title: "Domestic marketplace sellers", note: "Local seller — warranty and returns are handled by the marketplace seller." },
  { bucket: "cross_border", title: "Cross-border imports", note: "Import duty and tax are itemised in the landed total." },
];

function OrderDetailPage() {
  const { runID } = Route.useParams();
  const { user, isLoading } = useAuth();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [walletNote, setWalletNote] = useState<string | null>(null);
  const [quarantineOpen, setQuarantineOpen] = useState(false);
  const [legalOpen, setLegalOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(async () => {
    try {
      setDetail(await api<Detail>(`/v1/runs/${runID}/detail`));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "This order could not be loaded.");
    }
  }, [runID]);

  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  async function act(path: string, body?: unknown) {
    setBusy(true);
    setError(null);
    try {
      setDetail(await api<Detail>(path, { method: path.endsWith("/configuration") ? "PATCH" : "POST", body: body === undefined ? undefined : JSON.stringify(body) }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "That action failed.");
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

  if (isLoading) return <AppChrome><p role="status">Opening PressBuy…</p></AppChrome>;
  if (!user) return <AppChrome><SignInPanel title="Order" intro="Sign in to open this order." /></AppChrome>;

  if (!detail) {
    return (
      <AppChrome>
        {error ? (
          <div className="rounded-[22px] border border-border bg-card p-5">
            <h1 className="text-xl font-bold">This order could not be loaded</h1>
            <p className="mt-2 text-sm text-muted-foreground">{error}</p>
            <Button type="button" variant="outline" className="mt-4 rounded-full" onClick={() => void load()}>Try again</Button>
          </div>
        ) : (
          <p role="status">Loading this order…</p>
        )}
      </AppChrome>
    );
  }

  const quarantined = detail.vendorComparisons.filter((offer) => offer.bucket === "quarantined");

  return (
    <AppChrome>
      <Link to="/" className="text-sm font-medium underline underline-offset-4">Back to orders</Link>
      {error ? <p className="mt-3 text-sm text-destructive" role="alert">{error}</p> : null}

      <section className="mt-4 rounded-[22px] border border-border bg-card p-5">
        <p className="text-xs font-bold uppercase tracking-wide">{phaseLabel(detail.phase, detail.actionBanner?.kind)}</p>
        {detail.dryRun ? <p className="mt-1 text-xs font-bold text-warning">DRY RUN — simulated checkout, no merchant contacted</p> : null}
        {detail.orderConfirmationNumber ? <p className="mt-1 text-sm text-muted-foreground">Order {detail.orderConfirmationNumber}</p> : null}
        <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{detail.brandName}</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight">{detail.productTitle}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{detail.selectedVendorName || "Seller to be confirmed"}{detail.selectedVendorTierLabel ? ` · ${sellerTierLabel(detail.selectedVendorTierLabel)}` : ""}</p>
        <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Landed total</p>
        <p className="text-5xl font-bold tabular-nums sm:text-6xl">{detail.priceDisplay || "Pricing…"}</p>
        {detail.phase === "undoWindow" && countdownLabel(detail.contentState?.undoDeadline, now) ? (
          <p className="mt-2 text-sm font-semibold tabular-nums text-primary">Undo closes in {countdownLabel(detail.contentState?.undoDeadline, now)}</p>
        ) : null}
        {detail.phase === "scanning" ? (
          <Button type="button" className="mt-4 rounded-full" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/resume`)}>Finish pricing</Button>
        ) : null}
      </section>

      {detail.actionBanner && detail.phase === "needsAction" ? (
        <section className="mt-4 rounded-[22px] border border-warning/60 bg-card p-5">
          <h2 className="font-bold text-warning">{detail.actionBanner.title}</h2>
          <p className="mt-2 text-sm">{detail.actionBanner.body}</p>
          {detail.actionBanner.kind === "price_drift" || detail.actionBanner.kind === "spending_limit" ? (
            <Button type="button" className="mt-4 rounded-full" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/approve`)}>Approve updated total</Button>
          ) : null}
          {detail.actionBanner.kind === "three_ds" ? (
            <div className="mt-4 flex flex-wrap gap-3">
              {detail.sealedSessionURL ? (
                <a className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground" href={detail.sealedSessionURL} target="_blank" rel="noreferrer">Open bank verification</a>
              ) : null}
              <Button type="button" variant="outline" className="rounded-full" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/reconcile`)}>I&apos;ve finished — check status</Button>
            </div>
          ) : null}
        </section>
      ) : null}

      {detail.phase === "needsAction" && detail.candidates.length > 0 ? (
        <section className="mt-4 rounded-[22px] border border-border bg-card p-5">
          <h2 className="text-xl font-bold">Which item did you mean?</h2>
          <div className="mt-4 space-y-3">
            {detail.candidates.map((candidate) => {
              const digital = candidate.goodsClassification === "digital_in_app_content";
              return (
                <button
                  key={candidate.id}
                  type="button"
                  disabled={digital || busy}
                  className="flex w-full items-center gap-3 rounded-2xl border border-border px-4 py-3 text-left disabled:opacity-60"
                  onClick={() => void act(`/v1/runs/${runID}/select-candidate`, { candidateId: candidate.id })}
                >
                  <span className="flex size-7 items-center justify-center rounded-full bg-foreground text-sm font-bold text-background">{candidate.index + 1}</span>
                  <span>
                    <span className="block font-semibold">{candidate.title}</span>
                    {digital ? <span className="text-xs">Digital content — not purchasable through PressBuy</span> : null}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="mt-4 rounded-[22px] border border-border bg-card p-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Final selected configuration</p>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Seller</dt><dd>{detail.selectedVendorName}</dd></div>
          <div><dt className="text-muted-foreground">Payment</dt><dd>{detail.maskedPaymentMethod}</dd></div>
          <div><dt className="text-muted-foreground">Delivery to</dt><dd>{detail.shippingDestinationSummary}</dd></div>
          {detail.canonicalGTIN14 ? <div><dt className="text-muted-foreground">GTIN</dt><dd className="tabular-nums">{detail.canonicalGTIN14}</dd></div> : null}
          {detail.carrierName ? <div><dt className="text-muted-foreground">Carrier</dt><dd>{detail.carrierName}</dd></div> : null}
          {detail.trackingNumber ? <div><dt className="text-muted-foreground">Tracking</dt><dd>{detail.trackingNumber}</dd></div> : null}
          {detail.estimatedDelivery ? <div><dt className="text-muted-foreground">Estimated delivery</dt><dd>{detail.estimatedDelivery}</dd></div> : null}
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">Checkout: {checkoutLabel(detail.checkoutChannel)}</p>
      </section>

      <section className="mt-4 rounded-[22px] border border-border bg-card p-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Itemised landed cost</p>
        {detail.landedBreakdown ? (
          <div className="mt-3 space-y-2 text-sm">
            {(detail.landedBreakdown.lines.length > 0
              ? detail.landedBreakdown.lines.map((line) => [line.label, line.display] as const)
              : [
                  ["Goods", String(detail.landedBreakdown.goodsFobMinor)],
                  ["Shipping", String(detail.landedBreakdown.shippingMinor)],
                ]
            ).map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3"><span className="text-muted-foreground">{label}</span><span className="tabular-nums">{value}</span></div>
            ))}
            <p className="border-t border-dashed border-border pt-2 text-xs text-muted-foreground">Price source: {priceSourceLabel(detail.landedBreakdown.priceSourceUsed)} · {regimeLabel(detail.landedBreakdown.taxRegimeApplied)}</p>
            {detail.landedBreakdown.warnings.map((warning) => <p key={warning} className="text-xs text-warning">{warningLabel(warning)}</p>)}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">No breakdown is available for this order yet.</p>
        )}
      </section>

      <section className="mt-4 rounded-[22px] border border-border bg-card p-5">
        <div className="flex items-center justify-between">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Configuration</p>
          {!detail.canModifyOrSwitchVendor ? <span className="text-xs font-semibold text-muted-foreground">Locked</span> : null}
        </div>
        {detail.variations.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No variations for this item.</p> : null}
        {detail.variations.map((axis) => (
          <div key={axis.id} className="mt-3">
            <p className="text-sm font-semibold">{axis.label}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {axis.options.map((option) => (
                <button
                  key={option}
                  type="button"
                  disabled={!detail.canModifyOrSwitchVendor || busy}
                  className={`rounded-full border px-3 py-1.5 text-sm ${axis.selectedOption === option ? "border-foreground bg-foreground text-background" : "border-border bg-background"}`}
                  onClick={() => void act(`/v1/runs/${runID}/configuration`, { variations: { [axis.id]: option } })}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
        ))}
      </section>

      <section className="mt-4 space-y-4">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Sellers compared</p>
        {groups.map((group) => {
          const offers = detail.vendorComparisons.filter((offer) => offer.bucket === group.bucket);
          return (
            <div key={group.bucket} className="rounded-[22px] border border-border bg-card p-5">
              <h2 className="font-bold">{group.title}</h2>
              {group.note ? <p className="mt-1 text-xs text-muted-foreground">{group.note}</p> : null}
              {offers.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No sellers in this group.</p> : null}
              <div className="mt-3 space-y-3">
                {offers.map((offer) => (
                  <OfferCard key={offer.id} offer={offer} canSelect={detail.canModifyOrSwitchVendor} busy={busy} onSelect={() => void act(`/v1/runs/${runID}/configuration`, { selectedOfferId: offer.id })} />
                ))}
              </div>
            </div>
          );
        })}
        <div className="rounded-[22px] border border-border bg-card p-5">
          <button type="button" className="flex w-full items-center justify-between text-left font-bold" onClick={() => setQuarantineOpen((open) => !open)}>
            Quarantined listings <span className="text-sm font-semibold text-muted-foreground">{quarantined.length}</span>
          </button>
          {quarantineOpen ? (
            <div className="mt-3 space-y-3">
              {quarantined.length === 0 ? <p className="text-sm text-muted-foreground">Nothing was excluded.</p> : null}
              {quarantined.map((offer) => (
                <OfferCard key={offer.id} offer={offer} canSelect={false} busy={busy} onSelect={() => undefined} />
              ))}
            </div>
          ) : null}
        </div>
      </section>

      <section className="mt-4 rounded-[22px] border border-border bg-card p-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Timeline</p>
        {detail.timeline.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No timeline events yet.</p> : null}
        <ol className="mt-3 space-y-3">
          {detail.timeline.map((event) => (
            <li key={event.id} className="flex gap-3">
              <span className={`mt-1 size-2.5 shrink-0 rounded-full ${event.state === "warning" ? "bg-warning" : event.state === "cancelled" ? "bg-muted-foreground" : event.state === "current" ? "bg-foreground" : "bg-success"}`} />
              <span>
                <span className="block font-semibold">{event.title}</span>
                <span className="block text-sm text-muted-foreground">{event.detail}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-4 rounded-[22px] border border-border bg-card p-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">7h 50m live tracking · #{detail.loopholeWindow.currentGeneration}</p>
        <p className="mt-2 text-sm text-muted-foreground">
          {detail.loopholeWindow.isPinnedActive ? "The Dynamic Island session renews every 7 hours 50 minutes until delivery." : "Live tracking is paused. Apple Wallet tracking still updates."}
        </p>
        <Button type="button" variant="outline" className="mt-3 rounded-full" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/live-window`, { enabled: !detail.loopholeWindow.isPinnedActive })}>
          {detail.loopholeWindow.isPinnedActive ? "Pause 7h 50m tracking" : "Resume 7h 50m tracking"}
        </Button>
      </section>

      <section className="mt-4 rounded-[22px] border border-border bg-card p-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Apple Wallet</p>
        {detail.walletOrder.isEligible ? (
          <>
            <p className="mt-2 text-sm text-muted-foreground">Track this order in Apple Wallet with status updates as it ships.</p>
            {detail.walletOrder.signingConfigured ? (
              <Button type="button" variant="outline" className="mt-3 rounded-full" disabled={busy} onClick={() => void addWallet()}>Add to Apple Wallet</Button>
            ) : (
              <p className="mt-2 text-sm text-warning">Wallet signing is not configured yet, so the pass cannot be issued.</p>
            )}
            {walletNote ? <p className="mt-2 text-sm text-muted-foreground">{walletNote}</p> : null}
          </>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">Apple Wallet tracking becomes available once this order is purchased.</p>
        )}
      </section>

      {detail.dryRun ? (
        <section className="mt-4 rounded-[22px] border border-border bg-card p-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Dry-run simulation</p>
          <p className="mt-2 text-sm text-muted-foreground">Drive this simulated order through its states. No merchant is contacted.</p>
          {detail.phase === "delivered" || detail.phase === "cancelled" ? (
            <p className="mt-3 text-sm text-muted-foreground">This order has finished, so simulation is closed.</p>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              {[
                ["three_ds", "Simulate 3DS"],
                ["price_drift", "Simulate price drift"],
                ["shipped", "Mark shipped"],
                ["delivered", "Mark delivered"],
                ["rotate", "Rotate 7h50m window"],
              ].map(([event, label]) => (
                <Button key={event} type="button" variant="outline" className="rounded-full" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/simulate`, { event })}>
                  {label}
                </Button>
              ))}
            </div>
          )}
        </section>
      ) : null}

      <section className="mt-4 space-y-3">
        {detail.canConfirm ? (
          <Button type="button" className="h-12 w-full rounded-full bg-primary px-6 text-base text-primary-foreground sm:w-auto" disabled={busy} onClick={() => void act(`/v1/runs/${runID}/confirm`)}>
            Confirm buy · {detail.priceDisplay}
          </Button>
        ) : null}
        {detail.canCancelInPressBuy ? (
          confirmCancel ? (
            <div className="rounded-[22px] border border-border bg-card p-4">
              <p className="text-sm">{detail.cancellationPolicyNote}</p>
              <div className="mt-3 flex gap-2">
                <Button type="button" variant="outline" className="rounded-full" disabled={busy} onClick={() => { setConfirmCancel(false); void act(`/v1/runs/${runID}/cancel`); }}>Cancel order</Button>
                <Button type="button" variant="outline" className="rounded-full" onClick={() => setConfirmCancel(false)}>Keep order</Button>
              </div>
            </div>
          ) : (
            <Button type="button" variant="outline" className="rounded-full" disabled={busy} onClick={() => setConfirmCancel(true)}>Cancel order</Button>
          )
        ) : null}
      </section>

      <section className="mt-4 rounded-[22px] border border-border bg-card p-5">
        <p className="text-sm text-muted-foreground">By confirming, you authorise PressBuy to submit this order as your software agent using your pre-approved payment credential.</p>
        <button type="button" className="mt-2 text-sm font-semibold underline underline-offset-4" onClick={() => setLegalOpen((open) => !open)}>Purchase terms and fine print</button>
        {legalOpen ? (
          <div className="mt-3 space-y-2 text-sm text-muted-foreground">
            <p>Cancellation after merchant submission is not guaranteed.</p>
            <p>Landed totals include estimated GST/VAT, duty, and statutory border fees.</p>
            <p>3D Secure verification stays with your bank. PressBuy never sees card numbers or codes.</p>
            <p>Live tracking renews every 7 hours 50 minutes and can be paused.</p>
            <p>The store you buy from is the merchant of record.</p>
          </div>
        ) : null}
      </section>
    </AppChrome>
  );
}

function OfferCard({ offer, canSelect, busy, onSelect }: { offer: Offer; canSelect: boolean; busy: boolean; onSelect: () => void }) {
  const storeUrl = offer.affiliateOutboundUrl || offer.canonicalCheckoutUrl;
  return (
    <div className={`rounded-2xl border px-4 py-3 ${offer.isSelected ? "border-primary" : "border-border"}`}>
      <div className="flex flex-wrap justify-between gap-2">
        <div>
          <p className="font-semibold">{offer.vendorName}</p>
          <p className="text-xs text-muted-foreground">{offer.estimatedDelivery}</p>
        </div>
        <div className="text-right">
          <p className={`font-bold tabular-nums ${offer.isSelected ? "text-primary" : ""}`}>{offer.landedTotalDisplay}</p>
          <p className={`text-xs ${offer.deltaBadge.startsWith("-") ? "font-semibold text-success" : offer.deltaBadge === "Selected" ? "font-semibold text-primary" : "text-muted-foreground"}`}>{offer.deltaBadge}</p>
        </div>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{offer.itemPriceDisplay} · Shipping {offer.shippingDisplay} · Tax & duty {offer.taxAndDutyDisplay}</p>
      {offer.quarantineReasons.map((reason) => <p key={reason} className="text-xs text-warning">{quarantineLabel(reason)}</p>)}
      {offer.warnings.map((warning) => <p key={warning} className="text-xs text-warning">{warningLabel(warning)}</p>)}
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {offer.isSelected ? <span className="text-xs font-bold text-primary">Selected seller</span> : null}
        {!offer.isSelected && canSelect && offer.bucket !== "quarantined" ? (
          <Button type="button" variant="outline" size="sm" className="rounded-full" disabled={busy} onClick={onSelect}>Select</Button>
        ) : null}
        {!offer.inStock ? <span className="text-xs text-muted-foreground">Out of stock</span> : null}
        {storeUrl.startsWith("https://") ? (
          <a className="text-sm font-semibold underline underline-offset-4" href={storeUrl} target="_blank" rel="noreferrer">Open in Store App</a>
        ) : null}
      </div>
    </div>
  );
}
