import { useCallback, useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AppChrome, SignInPanel } from "@/components/AppChrome";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/useAuth";
import { api } from "@/lib/client";
import { regionCurrency } from "@/lib/labels";
import { surface } from "@/components/press";

export const Route = createFileRoute("/setup")({
  component: SetupPage,
});

interface Profile {
  countryCode: string;
  currencyCode: string;
  postalCode: string;
  autoBuyUndoMaxMinor: number;
  instantConfirmMaxMinor: number;
  includeClubPricing: boolean;
  maskedPaymentSummary: string;
  shippingSummary: string;
  dryRunCheckout: boolean;
  aiConsentAtEpochSec: number | null;
  hasBuyerProfile: boolean;
  hasFallbackStreetProfile: boolean;
  hasBrowserProfile: boolean;
  hasOrderIntent: boolean;
  hasZeroFxOrderIntent: boolean;
}

function SetupPage() {
  const { user, isLoading, signOut } = useAuth();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [countryCode, setCountryCode] = useState("AU");
  const [postalCode, setPostalCode] = useState("");
  const [masked, setMasked] = useState("");
  const [shipping, setShipping] = useState("");
  const [undo, setUndo] = useState("");
  const [confirmMax, setConfirmMax] = useState("");
  const [club, setClub] = useState(false);
  const [dryRun, setDryRun] = useState(true);
  const [consent, setConsent] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api<Profile>("/v1/profile");
      setProfile(next);
      setCountryCode(next.countryCode);
      setPostalCode(next.postalCode);
      setMasked(next.maskedPaymentSummary);
      setShipping(next.shippingSummary);
      setUndo((next.autoBuyUndoMaxMinor / 100).toFixed(2));
      setConfirmMax((next.instantConfirmMaxMinor / 100).toFixed(2));
      setClub(next.includeClubPricing);
      setDryRun(next.dryRunCheckout);
      setConsent(next.aiConsentAtEpochSec !== null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Setup could not be loaded.");
    }
  }, []);

  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  async function save() {
    const undoMinor = Math.round(Number(undo) * 100);
    const confirmMinor = Math.round(Number(confirmMax) * 100);
    if (!Number.isFinite(undoMinor) || !Number.isFinite(confirmMinor)) {
      setError("Enter both spending thresholds as amounts, for example 40.00.");
      return;
    }
    if (confirmMinor < undoMinor) {
      setError("The instant-confirm maximum must be at least the auto-buy maximum.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await api<Profile>("/v1/profile", {
        method: "PUT",
        body: JSON.stringify({
          countryCode,
          postalCode,
          autoBuyUndoMaxMinor: undoMinor,
          instantConfirmMaxMinor: confirmMinor,
          includeClubPricing: club,
          maskedPaymentSummary: masked,
          shippingSummary: shipping,
          dryRunCheckout: dryRun,
        }),
      });
      setProfile(next);
      setSaved("Saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Setup could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  if (isLoading) return <AppChrome title="Setup"><p role="status">Opening PressBuy…</p></AppChrome>;
  if (!user) return <AppChrome tabs={false}><SignInPanel title="Setup" intro="Sign in to set region, spending limits, and consent." /></AppChrome>;

  return (
    <AppChrome title="Setup">
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      {!profile && error ? <button type="button" className="mt-3 rounded-full bg-white px-4 py-2 text-sm font-semibold" onClick={() => void load()}>Try again</button> : null}

      <section id="region" className={`p-4 ${surface}`}>
        <p className="text-[11px] font-semibold tracking-[0.16em] text-muted-foreground">REGION</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {[["AU", "Australia"], ["GB", "United Kingdom"], ["US", "United States"]].map(([code, label]) => (
            <button key={code} type="button" className={`h-10 rounded-full px-4 text-sm font-semibold ${countryCode === code ? "bg-primary text-white" : "bg-[#f3f0ea]"}`} onClick={() => setCountryCode(code ?? "AU")}>
              {label}
            </button>
          ))}
        </div>
        <Input className="mt-3" value={postalCode} onChange={(event) => setPostalCode(event.target.value)} aria-label="Postal or ZIP code" placeholder="Postal / ZIP code" />
        <p className="mt-2 text-xs text-muted-foreground">New captures use {regionCurrency(countryCode).code}. Duty and tax follow this region.</p>
      </section>

      <section className={`mt-3 p-4 ${surface}`}>
        <p className="text-[11px] font-semibold tracking-[0.16em] text-muted-foreground">CARD AND DELIVERY</p>
        <Input className="mt-3" value={masked} onChange={(event) => setMasked(event.target.value)} aria-label="Masked card summary" />
        <Input className="mt-3" value={shipping} onChange={(event) => setShipping(event.target.value)} aria-label="Delivery summary" />
        {profile ? (
          <ul className="mt-3 space-y-1 text-sm text-muted-foreground">
            <li>Buyer profile: {profile.hasBuyerProfile ? "On file" : "Not set"}</li>
            <li>Street fallback: {profile.hasFallbackStreetProfile ? "On file" : "Not set"}</li>
            <li>Browser profile: {profile.hasBrowserProfile ? "On file" : "Not set"}</li>
            <li>Payment credential: {profile.hasOrderIntent ? "On file" : "Not set"}</li>
            <li>Zero-FX credential: {profile.hasZeroFxOrderIntent ? "On file" : "Not set"}</li>
          </ul>
        ) : null}
        <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={club} onChange={(event) => setClub(event.target.checked)} /> Include club pricing where offered</label>
        <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={dryRun} onChange={(event) => setDryRun(event.target.checked)} /> Dry-run checkout (simulated, no merchant contact)</label>
      </section>

      <section id="thresholds" className={`mt-3 p-4 ${surface}`}>
        <p className="text-[11px] font-semibold tracking-[0.16em] text-muted-foreground">SPENDING THRESHOLDS</p>
        <label className="mt-3 block text-sm">Auto-buy undo maximum ({regionCurrency(countryCode).symbol})<Input className="mt-1" value={undo} onChange={(event) => setUndo(event.target.value)} inputMode="decimal" /></label>
        <p className="mt-1 text-xs text-muted-foreground">At or below this amount, PressBuy starts the purchase and gives you a short undo window.</p>
        <label className="mt-3 block text-sm">Instant confirm maximum ({regionCurrency(countryCode).symbol})<Input className="mt-1" value={confirmMax} onChange={(event) => setConfirmMax(event.target.value)} inputMode="decimal" /></label>
        <p className="mt-1 text-xs text-muted-foreground">Above this amount, PressBuy asks again before spending.</p>
      </section>

      <button type="button" className="mt-3 h-12 w-full rounded-full bg-primary text-base font-semibold text-white disabled:opacity-60" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save setup"}</button>
      {saved ? <p className="mt-2 text-sm text-success">{saved}</p> : null}

      <Link to="/pay" className={`mt-3 block p-4 ${surface}`}>
        <p className="text-[11px] font-semibold tracking-[0.16em] text-muted-foreground">PAY</p>
        <p className="mt-1 font-semibold">Card, delivery and spending caps</p>
        <p className="mt-1 text-sm text-muted-foreground">Card numbers are entered only on PressBuy Pay.</p>
      </Link>

      <section className={`mt-3 p-4 ${surface}`}>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={consent}
            onChange={(event) => {
              const next = event.target.checked;
              setConsent(next);
              void api("/v1/profile", { method: "PUT", body: JSON.stringify({ aiConsent: next }) }).catch((err: unknown) => {
                setConsent(!next);
                setError(err instanceof Error ? err.message : "Consent could not be saved.");
              });
            }}
          />
          Allow screenshots to be sent for identification
        </label>
      </section>

      <section id="keys" className={`mt-3 p-4 ${surface}`}>
        <p className="text-[11px] font-semibold tracking-[0.16em] text-muted-foreground">BAKE-OFF KEYS</p>
        <p className="mt-2 text-sm text-muted-foreground">Live providers read API keys from the server environment. Until a key is set, that provider scores as an offline stand-in and is left out of the leader percentage.</p>
      </section>

      <section className={`mt-3 p-4 ${surface}`}>
        <p className="text-[11px] font-semibold tracking-[0.16em] text-muted-foreground">FOUR WAYS TO CAPTURE</p>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
          <li>Action Button: press and hold while an item is on screen.</li>
          <li>Share Sheet: share a screenshot or product link, then choose PressBuy.</li>
          <li>Visual Intelligence: point the camera control at an item and choose PressBuy.</li>
          <li>In Orders: tap +, then paste a link or choose a photo.</li>
        </ol>
      </section>

      <section className={`mt-3 p-4 ${surface}`}>
        <Button type="button" variant="outline" className="h-11 w-full rounded-full bg-white" onClick={() => signOut()}>Sign out</Button>
        {deleteOpen ? (
          <div className="mt-3">
            <p className="text-sm">This permanently deletes your orders, profile and payment setup. This cannot be undone.</p>
            <div className="mt-3 flex gap-2">
              <Button type="button" variant="outline" className="rounded-full bg-white" onClick={() => {
                void api("/v1/account", { method: "DELETE" }).then(() => signOut()).catch((err: unknown) => setError(err instanceof Error ? err.message : "Account could not be deleted."));
              }}>Delete account</Button>
              <Button type="button" variant="outline" className="rounded-full bg-white" onClick={() => setDeleteOpen(false)}>Keep my account</Button>
            </div>
          </div>
        ) : (
          <button type="button" className="mt-3 block text-sm font-semibold text-destructive" onClick={() => setDeleteOpen(true)}>Delete account</button>
        )}
      </section>
      <p className="mt-4 text-center text-sm text-muted-foreground">
        <Link to="/terms" className="font-medium underline underline-offset-4">Terms</Link>
        {" · "}
        <Link to="/privacy" className="font-medium underline underline-offset-4">Privacy</Link>
      </p>
    </AppChrome>
  );
}
