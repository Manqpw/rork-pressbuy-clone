import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Apple,
  Check,
  CreditCard,
  Globe,
  Loader2,
  Lock,
  LogOut,
  MapPin,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";

import { CardVault, CROSSMINT_CLIENT_KEY_MISSING_MESSAGE, type VaultedCard } from "@/components/CardVault";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getAccessToken, useAuth } from "@/hooks/useAuth";
import {
  ApiRequestError,
  isCrossmintNotConfigured,
  payApi,
} from "@/lib/backend";
import type {
  CurrencyCode,
  Market,
  PayBuyerProfileRequest,
  PayStatusResponse,
  ShoppingProfile,
} from "@/lib/contracts";
import { formatMinor, parseDecimalToMinor } from "@/lib/money";
import { seo } from "@/lib/seo";

export const Route = createFileRoute("/pay")({
  head: (ctx) =>
    seo(ctx, {
      title: "PressBuy Pay — set up your card, delivery and buying limits",
      description:
        "Sign in to PressBuy Pay to vault a card with Crossmint, save locker and street delivery profiles, and set domestic and zero-FX order intents for the PressBuy iPhone app.",
    }),
  component: IndexPage,
});

const CROSSMINT_CLIENT_API_KEY: string | undefined = import.meta.env.VITE_CROSSMINT_CLIENT_API_KEY as
  | string
  | undefined;

const NOT_CONFIGURED_MESSAGE =
  "Crossmint is not configured on the server yet, so this step cannot finish right now. Nothing was charged and no card was vaulted. Please try again later, or ask the site owner to finish the Crossmint setup.";

// ---------------------------------------------------------------------------
// Small shared pieces
// ---------------------------------------------------------------------------

function describeError(err: unknown): string {
  if (isCrossmintNotConfigured(err)) return NOT_CONFIGURED_MESSAGE;
  if (err instanceof ApiRequestError) return err.message;
  return "Something went wrong. Please try again.";
}

function errorIsNotConfigured(err: unknown): boolean {
  return isCrossmintNotConfigured(err);
}

function StepShell({
  number,
  title,
  intro,
  done,
  children,
}: {
  number: number;
  title: string;
  intro: string;
  done: boolean;
  children: ReactNode;
}) {
  return (
    <section className="rounded-[22px] border border-border bg-card px-5 py-5 sm:px-7 sm:py-6" aria-labelledby={`step-${number}`}>
      <div className="flex items-start gap-4">
        <span
          aria-hidden="true"
          className={
            done
              ? "flex size-9 shrink-0 items-center justify-center rounded-full bg-success text-white tabular-nums"
              : "flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-background text-sm font-semibold tabular-nums"
          }
        >
          {done ? <Check className="size-4" /> : number}
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Step {number}</p>
          <h2 id={`step-${number}`} className="mt-1 text-xl font-bold tracking-tight">
            {title}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{intro}</p>
          {done ? (
            <p className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-success" role="status">
              <Check className="size-4" /> Saved on your PressBuy profile.
            </p>
          ) : null}
        </div>
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}

function InlineNotice({ tone, children }: { tone: "warning" | "error" | "success"; children: ReactNode }) {
  const classes =
    tone === "warning"
      ? "border-warning/50 bg-background text-foreground"
      : tone === "success"
        ? "border-success/40 bg-background text-success"
        : "border-destructive/40 bg-background text-destructive";
  return (
    <div className={`rounded-2xl border border-dashed px-4 py-3 text-sm leading-relaxed ${classes}`} role={tone === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null;
  return (
    <p className="mt-1.5 text-xs text-destructive" role="alert">
      {message}
    </p>
  );
}

function Perforation() {
  return <div aria-hidden="true" className="mx-2 border-t border-dashed border-border" />;
}

function SiteFooter() {
  return (
    <footer className="mt-10">
      <Perforation />
      <div className="flex flex-wrap items-center justify-between gap-3 pt-5 text-sm text-muted-foreground">
        <p>
          <Link to="/" className="font-medium underline underline-offset-4 hover:text-foreground">Orders</Link>
          {" · "}
          PressBuy Pay · Card details are entered only in Crossmint&apos;s hosted form.
        </p>
        <nav aria-label="Legal" className="flex gap-5">
          <Link to="/terms" className="font-medium underline underline-offset-4 hover:text-foreground">
            Terms
          </Link>
          <Link to="/privacy" className="font-medium underline underline-offset-4 hover:text-foreground">
            Privacy
          </Link>
        </nav>
      </div>
    </footer>
  );
}

function Header({ signedInEmail }: { signedInEmail?: string }) {
  const { signOut } = useAuth();
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">PressBuy</p>
        <p className="text-lg font-bold tracking-tight">Pay docket</p>
      </div>
      {signedInEmail ? (
        <div className="flex items-center gap-3">
          <p className="max-w-[180px] truncate text-sm text-muted-foreground" title={signedInEmail}>
            {signedInEmail}
          </p>
          <Button type="button" variant="outline" size="sm" className="rounded-full" onClick={() => signOut()}>
            <LogOut className="size-4" /> Sign out
          </Button>
        </div>
      ) : null}
    </header>
  );
}

// ---------------------------------------------------------------------------
// Signed-out view
// ---------------------------------------------------------------------------

function SignedOut() {
  const { signIn, signInLocally, isSigningIn, error, clearError } = useAuth();
  const local = typeof window !== "undefined" && (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <Header />
      <main className="mt-10">
        <h1 className="text-4xl font-bold leading-[1.08] tracking-tight sm:text-5xl">
          Set up once.
          <br />
          Buy from your iPhone later.
        </h1>
        <p className="mt-4 max-w-xl text-base leading-relaxed text-muted-foreground">
          PressBuy Pay is the setup page for the PressBuy iPhone app. Sign in, vault a card through
          Crossmint&apos;s hosted form, save where parcels should go, and set the spending caps PressBuy
          is allowed to use. Your full card number is never typed into this site.
        </p>

        <div className="mt-8 flex flex-col gap-3 sm:flex-row">
          {local ? (
            <Button
              type="button"
              className="h-12 rounded-full bg-foreground px-6 text-base text-background hover:bg-foreground/90"
              disabled={isSigningIn}
              onClick={() => {
                clearError();
                void signInLocally();
              }}
            >
              Continue locally
            </Button>
          ) : null}
          <Button
            type="button"
            className="h-12 rounded-full bg-foreground px-6 text-base text-background hover:bg-foreground/90"
            disabled={isSigningIn}
            onClick={() => {
              clearError();
              void signIn("apple");
            }}
          >
            <Apple className="size-5" /> Continue with Apple
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-12 rounded-full bg-card px-6 text-base"
            disabled={isSigningIn}
            onClick={() => {
              clearError();
              void signIn("google");
            }}
          >
            <span aria-hidden="true" className="text-base font-bold">
              G
            </span>
            Continue with Google
          </Button>
        </div>
        {isSigningIn ? (
          <p className="mt-3 inline-flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" /> Opening sign-in…
          </p>
        ) : null}
        {error ? (
          <div className="mt-4 max-w-xl">
            <InlineNotice tone="error">{error}</InlineNotice>
          </div>
        ) : null}

        <ol className="mt-12 space-y-0">
          {[
            {
              icon: CreditCard,
              title: "1 · Vault a card with Crossmint",
              body: "Card numbers go only into Crossmint's hosted form. PressBuy keeps the payment-method id, brand and last four digits.",
            },
            {
              icon: MapPin,
              title: "2 · Locker and street delivery profiles",
              body: "Save a Parcel Locker or PO Box address, plus a street fallback if a locker is rejected at checkout.",
            },
            {
              icon: Globe,
              title: "3 · Browser profile",
              body: "Create the Crossmint browser profile PressBuy uses when it completes a purchase on your behalf.",
            },
            {
              icon: ShieldCheck,
              title: "4 · Domestic and zero-FX order intents",
              body: "Set a maximum amount per currency. An order intent is a cap, not a charge — PressBuy never pays above it.",
            },
          ].map((step, index) => (
            <li key={step.title}>
              {index > 0 ? <Perforation /> : null}
              <div className="flex gap-4 py-5">
                <step.icon className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div>
                  <h2 className="font-semibold">{step.title}</h2>
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
                </div>
              </div>
            </li>
          ))}
        </ol>

        <div className="mt-4 flex items-start gap-3 rounded-[22px] border border-border bg-card px-5 py-4">
          <Lock className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm leading-relaxed text-muted-foreground">
            No card number, security code or one-time code is entered on this site, stored by PressBuy,
            or sent to the PressBuy server. Signing in uses Rork Auth with Apple or Google.
          </p>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Buyer-profile form (locker / street)
// ---------------------------------------------------------------------------

const buyerProfileSchema = z.object({
  fullName: z.string().trim().min(2, "Enter the recipient's full name"),
  email: z
    .string()
    .trim()
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter a valid email address"),
  phone: z
    .string()
    .trim()
    .regex(/^[+0-9][0-9\s().-]{6,}$/, "Enter a valid phone number"),
  addressLine1: z.string().trim().min(3, "Enter the street address or locker / PO Box line"),
  addressLine2: z.string().trim().optional(),
  city: z.string().trim().min(2, "Enter the city or suburb"),
  region: z.string().trim().min(1, "Enter the state, region or county"),
  postalCode: z.string().trim().min(3, "Enter the postal or ZIP code"),
  countryCode: z.enum(["AU", "GB", "US"]),
});

type BuyerProfileValues = z.infer<typeof buyerProfileSchema>;

function BuyerProfileForm({
  kind,
  heading,
  hint,
  onSaved,
}: {
  kind: "locker" | "street";
  heading: string;
  hint: string;
  onSaved: (profile: ShoppingProfile) => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);
  const [saved, setSaved] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<BuyerProfileValues>({
    resolver: zodResolver(buyerProfileSchema),
    defaultValues: {
      fullName: "",
      email: "",
      phone: "",
      addressLine1: "",
      addressLine2: "",
      city: "",
      region: "",
      postalCode: "",
      countryCode: "AU",
    },
  });

  async function onSubmit(values: BuyerProfileValues) {
    setFormError(null);
    setNotConfigured(false);
    setSaved(false);
    const input: PayBuyerProfileRequest = {
      kind,
      fullName: values.fullName,
      email: values.email,
      phone: values.phone,
      addressLine1: values.addressLine1,
      ...(values.addressLine2 ? { addressLine2: values.addressLine2 } : {}),
      city: values.city,
      region: values.region,
      postalCode: values.postalCode,
      countryCode: values.countryCode as Market,
    };
    try {
      const profile = await payApi.createBuyerProfile(input);
      setSaved(true);
      onSaved(profile);
    } catch (err) {
      setNotConfigured(errorIsNotConfigured(err));
      setFormError(describeError(err));
    }
  }

  const textField = (
    name: "fullName" | "email" | "phone" | "addressLine1" | "addressLine2" | "city" | "region" | "postalCode",
    label: string,
    autoComplete: string,
    inputMode?: "email" | "tel",
  ) => (
    <div>
      <Label htmlFor={`${kind}-${name}`}>{label}</Label>
      <Input
        id={`${kind}-${name}`}
        className="mt-1.5 rounded-xl bg-background"
        autoComplete={autoComplete}
        inputMode={inputMode}
        aria-invalid={errors[name] ? true : undefined}
        {...register(name)}
      />
      <FieldError message={errors[name]?.message} />
    </div>
  );

  return (
    <form onSubmit={(event) => void handleSubmit(onSubmit)(event)} noValidate>
      <h3 className="font-semibold">{heading}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{hint}</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {textField("fullName", "Recipient full name", "name")}
        {textField("email", "Email", "email", "email")}
        {textField("phone", "Phone", "tel", "tel")}
        <div>
          <Label htmlFor={`${kind}-countryCode`}>Country</Label>
          <select
            id={`${kind}-countryCode`}
            className="mt-1.5 h-10 w-full rounded-xl border border-input bg-background px-3 text-sm"
            {...register("countryCode")}
          >
            <option value="AU">Australia (AUD)</option>
            <option value="GB">United Kingdom (GBP)</option>
            <option value="US">United States (USD)</option>
          </select>
          <FieldError message={errors.countryCode?.message} />
        </div>
        {textField("addressLine1", kind === "locker" ? "Locker / PO Box address line" : "Street address line", kind === "locker" ? "street-address" : "street-address")}
        {textField("addressLine2", "Address line 2 (optional)", "address-line2")}
        {textField("city", "City / suburb", "address-level2")}
        {textField("region", kind === "locker" ? "State / region" : "State / region", "address-level1")}
        {textField("postalCode", "Postal / ZIP code", "postal-code")}
      </div>
      {saved ? (
        <div className="mt-4">
          <InlineNotice tone="success">
            {kind === "locker" ? "Locker profile saved." : "Street profile saved."} It is now on your PressBuy profile.
          </InlineNotice>
        </div>
      ) : null}
      {formError ? (
        <div className="mt-4">
          <InlineNotice tone={notConfigured ? "warning" : "error"}>{formError}</InlineNotice>
        </div>
      ) : null}
      <Button type="submit" variant="outline" className="mt-5 rounded-full bg-background" disabled={isSubmitting}>
        {isSubmitting ? (
          <>
            <Loader2 className="size-4 animate-spin" /> Saving…
          </>
        ) : kind === "locker" ? (
          "Save locker profile"
        ) : (
          "Save street profile"
        )}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Order-intent form (domestic / zero-FX)
// ---------------------------------------------------------------------------

const orderIntentSchema = z.object({
  maxAmount: z.string().trim().min(1, "Enter the maximum amount"),
  currency: z.enum(["AUD", "GBP", "USD"]),
});

type OrderIntentValues = z.infer<typeof orderIntentSchema>;

function OrderIntentForm({
  kind,
  heading,
  hint,
  card,
  onSaved,
}: {
  kind: "domestic" | "zero_fx";
  heading: string;
  hint: string;
  card: VaultedCard | null;
  onSaved: (profile: ShoppingProfile) => void;
}) {
  const [formError, setFormError] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);
  const [savedAmount, setSavedAmount] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<OrderIntentValues>({
    resolver: zodResolver(orderIntentSchema),
    defaultValues: { maxAmount: "", currency: "AUD" },
  });

  async function onSubmit(values: OrderIntentValues) {
    setFormError(null);
    setNotConfigured(false);
    setSavedAmount(null);
    if (!card) {
      setFormError("Vault a card in step 1 first — the order intent is attached to that card.");
      return;
    }
    const maxAmountMinor = parseDecimalToMinor(values.maxAmount);
    if (maxAmountMinor === null) {
      setError("maxAmount", { message: "Enter an amount above zero, with at most two decimal places" });
      return;
    }
    try {
      const profile = await payApi.createOrderIntent({
        kind,
        paymentMethodId: card.paymentMethodId,
        cardBrand: card.cardBrand,
        cardLast4: card.cardLast4,
        maxAmountMinor,
        currency: values.currency as CurrencyCode,
      });
      setSavedAmount(formatMinor(maxAmountMinor, values.currency));
      onSaved(profile);
    } catch (err) {
      setNotConfigured(errorIsNotConfigured(err));
      setFormError(describeError(err));
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(onSubmit)(event)} noValidate>
      <h3 className="font-semibold">{heading}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{hint}</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${kind}-maxAmount`}>Maximum amount</Label>
          <Input
            id={`${kind}-maxAmount`}
            className="mt-1.5 rounded-xl bg-background tabular-nums"
            inputMode="decimal"
            placeholder="250.00"
            aria-invalid={errors.maxAmount ? true : undefined}
            {...register("maxAmount")}
          />
          <FieldError message={errors.maxAmount?.message} />
        </div>
        <div>
          <Label htmlFor={`${kind}-currency`}>Currency</Label>
          <select
            id={`${kind}-currency`}
            className="mt-1.5 h-10 w-full rounded-xl border border-input bg-background px-3 text-sm"
            {...register("currency")}
          >
            <option value="AUD">AUD — Australian dollars</option>
            <option value="GBP">GBP — British pounds</option>
            <option value="USD">USD — US dollars</option>
          </select>
          <FieldError message={errors.currency?.message} />
        </div>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        {card
          ? `Attached to ${card.cardBrand} ••${card.cardLast4}. This is a cap, not a charge.`
          : "Unavailable until a card is vaulted in step 1."}
      </p>
      {savedAmount ? (
        <div className="mt-4">
          <InlineNotice tone="success">Order intent saved with a maximum of {savedAmount}.</InlineNotice>
        </div>
      ) : null}
      {formError ? (
        <div className="mt-4">
          <InlineNotice tone={notConfigured ? "warning" : "error"}>{formError}</InlineNotice>
        </div>
      ) : null}
      <Button type="submit" className="mt-5 rounded-full" disabled={!card || isSubmitting}>
        {isSubmitting ? (
          <>
            <Loader2 className="size-4 animate-spin" /> Saving…
          </>
        ) : kind === "domestic" ? (
          "Save domestic order intent"
        ) : (
          "Save zero-FX order intent"
        )}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Signed-in page
// ---------------------------------------------------------------------------

function hasCardSummary(profile: ShoppingProfile): boolean {
  const summary = profile.maskedPaymentSummary.trim();
  return summary.length > 0 && !/no card|not.*set|none/i.test(summary);
}

function SignedIn() {
  const { user } = useAuth();
  const [status, setStatus] = useState<PayStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [jwt, setJwt] = useState<string | null>(null);
  const [jwtError, setJwtError] = useState<string | null>(null);
  const [vaultedCard, setVaultedCard] = useState<VaultedCard | null>(null);

  const [browserBusy, setBrowserBusy] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [browserNotConfigured, setBrowserNotConfigured] = useState(false);
  const [browserSaved, setBrowserSaved] = useState(false);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      const next = await payApi.getStatus();
      setStatus(next);
    } catch (err) {
      setStatusError(describeError(err));
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const token = await getAccessToken();
      if (cancelled) return;
      if (token) setJwt(token);
      else setJwtError("Your session could not be refreshed. Sign out and sign in again, then vault your card.");
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const applyProfile = useCallback((profile: ShoppingProfile) => {
    setStatus((current) =>
      current ? { crossmintConfigured: current.crossmintConfigured, profile } : current,
    );
  }, []);

  const profile: ShoppingProfile | null = status?.profile ?? null;
  const crossmintConfigured = status?.crossmintConfigured ?? null;
  const vaultStepDone = vaultedCard !== null || (profile !== null && hasCardSummary(profile));

  async function createBrowserProfile() {
    setBrowserBusy(true);
    setBrowserError(null);
    setBrowserNotConfigured(false);
    setBrowserSaved(false);
    try {
      const next = await payApi.createBrowserProfile();
      applyProfile(next);
      setBrowserSaved(true);
    } catch (err) {
      setBrowserNotConfigured(errorIsNotConfigured(err));
      setBrowserError(describeError(err));
    } finally {
      setBrowserBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <Header signedInEmail={user?.email} />
      <main className="mt-8">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Connect your payment setup</h1>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
          Complete the four steps below. PressBuy on your iPhone uses what you save here — your card
          vault, delivery profiles and spending caps — and nothing else.
        </p>

        {statusLoading ? (
          <div className="mt-8 rounded-[22px] border border-border bg-card px-6 py-10 text-center" role="status">
            <Loader2 className="mx-auto size-6 animate-spin text-muted-foreground" />
            <p className="mt-3 text-sm text-muted-foreground">Loading your PressBuy Pay status…</p>
          </div>
        ) : statusError || !status ? (
          <div className="mt-8 space-y-4">
            <InlineNotice tone="error">
              {statusError ?? "Your status could not be loaded."}
            </InlineNotice>
            <Button type="button" variant="outline" className="rounded-full bg-card" onClick={() => void loadStatus()}>
              <RefreshCw className="size-4" /> Try loading again
            </Button>
          </div>
        ) : (
          <div className="mt-8 space-y-5">
            {crossmintConfigured === false ? (
              <InlineNotice tone="warning">
                Crossmint is not configured on the server yet. You can still read this page, but saving a
                buyer profile, browser profile or order intent will not finish until the site owner
                completes the Crossmint setup. Nothing will be charged.
              </InlineNotice>
            ) : null}

            {profile && profile.maskedPaymentSummary.trim() && hasCardSummary(profile) ? (
              <p className="text-sm text-muted-foreground">
                On file: <span className="font-medium text-foreground">{profile.maskedPaymentSummary}</span>
                {profile.shippingSummary.trim() ? <> · {profile.shippingSummary}</> : null}
              </p>
            ) : null}

            <StepShell
              number={1}
              title="Vault a card with Crossmint"
              intro="Enter the card only in Crossmint's hosted form below. PressBuy receives a payment-method id, the card brand and the last four digits — never the full number, security code or one-time code."
              done={vaultStepDone}
            >
              {!CROSSMINT_CLIENT_API_KEY ? (
                <div className="rounded-2xl border border-dashed border-border bg-background px-4 py-4 text-sm leading-relaxed text-muted-foreground" role="status">
                  {CROSSMINT_CLIENT_KEY_MISSING_MESSAGE} (VITE_CROSSMINT_CLIENT_API_KEY is not set for this site). This step is disabled until it is added; the steps below still work.
                </div>
              ) : jwt ? (
                <CardVault
                  jwt={jwt}
                  clientApiKey={CROSSMINT_CLIENT_API_KEY}
                  onVaulted={(card) => setVaultedCard(card)}
                />
              ) : jwtError ? (
                <InlineNotice tone="error">{jwtError}</InlineNotice>
              ) : (
                <p className="inline-flex items-center gap-2 text-sm text-muted-foreground" role="status">
                  <Loader2 className="size-4 animate-spin" /> Preparing the secure Crossmint card form…
                </p>
              )}
            </StepShell>

            <Perforation />

            <StepShell
              number={2}
              title="Delivery profiles"
              intro="Save a Parcel Locker or PO Box profile, and a street address as fallback if a merchant or carrier rejects a locker at checkout."
              done={Boolean(profile?.hasBuyerProfile && profile?.hasFallbackStreetProfile)}
            >
              <div className="space-y-8">
                <BuyerProfileForm
                  kind="locker"
                  heading="Parcel Locker / PO Box"
                  hint={profile?.hasBuyerProfile ? "A locker profile is already saved — save again only to replace it." : "Where most parcels should be delivered."}
                  onSaved={applyProfile}
                />
                <div className="border-t border-dashed border-border" aria-hidden="true" />
                <BuyerProfileForm
                  kind="street"
                  heading="Street address fallback"
                  hint={profile?.hasFallbackStreetProfile ? "A street fallback is already saved — save again only to replace it." : "Used automatically if a locker address is rejected."}
                  onSaved={applyProfile}
                />
              </div>
            </StepShell>

            <Perforation />

            <StepShell
              number={3}
              title="Browser profile"
              intro="Create the Crossmint browser profile PressBuy uses to complete purchases. If one already exists for your Crossmint account, it is reused."
              done={Boolean(profile?.hasBrowserProfile)}
            >
              {browserSaved ? (
                <InlineNotice tone="success">Browser profile saved on your PressBuy profile.</InlineNotice>
              ) : null}
              {browserError ? (
                <div className={browserSaved ? "mt-4" : undefined}>
                  <InlineNotice tone={browserNotConfigured ? "warning" : "error"}>{browserError}</InlineNotice>
                </div>
              ) : null}
              <Button
                type="button"
                variant="outline"
                className="mt-4 rounded-full bg-background"
                disabled={browserBusy}
                onClick={() => void createBrowserProfile()}
              >
                {browserBusy ? (
                  <>
                    <Loader2 className="size-4 animate-spin" /> Creating…
                  </>
                ) : profile?.hasBrowserProfile ? (
                  "Recreate browser profile"
                ) : (
                  "Create browser profile"
                )}
              </Button>
            </StepShell>

            <Perforation />

            <StepShell
              number={4}
              title="Order intents — your spending caps"
              intro="Set the most PressBuy may pay for one purchase, in your home currency (domestic) and in a foreign currency without the card FX spread (zero-FX). An intent is a cap, not a charge."
              done={Boolean(profile?.hasOrderIntent && profile?.hasZeroFxOrderIntent)}
            >
              <div className="space-y-8">
                <OrderIntentForm
                  kind="domestic"
                  heading="Domestic order intent"
                  hint={profile?.hasOrderIntent ? "A domestic intent is already saved — save again only to replace its cap." : "For purchases billed in your home currency."}
                  card={vaultedCard}
                  onSaved={applyProfile}
                />
                <div className="border-t border-dashed border-border" aria-hidden="true" />
                <OrderIntentForm
                  kind="zero_fx"
                  heading="Zero-FX order intent"
                  hint={profile?.hasZeroFxOrderIntent ? "A zero-FX intent is already saved — save again only to replace its cap." : "For purchases billed in USD or GBP, with no card FX spread."}
                  card={vaultedCard}
                  onSaved={applyProfile}
                />
              </div>
            </StepShell>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button type="button" variant="outline" className="rounded-full bg-card" onClick={() => void loadStatus()} disabled={statusLoading}>
                <RefreshCw className="size-4" /> Refresh status
              </Button>
              <p className="text-sm text-muted-foreground">Done here? Return to the PressBuy iPhone app — your setup is already saved.</p>
            </div>
          </div>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}

function IndexPage() {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-12 sm:px-6">
        <Header />
        <div className="mt-16 text-center" role="status">
          <Loader2 className="mx-auto size-6 animate-spin text-muted-foreground" />
          <p className="mt-3 text-sm text-muted-foreground">Loading PressBuy Pay…</p>
        </div>
        <SiteFooter />
      </div>
    );
  }

  return user ? <SignedIn /> : <SignedOut />;
}
