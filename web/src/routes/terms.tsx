import { createFileRoute, Link } from "@tanstack/react-router";
import { seo } from "@/lib/seo";

export const Route = createFileRoute("/terms")({
  head: (ctx) =>
    seo(ctx, {
      title: "Terms — PressBuy Pay",
      description: "The terms for using PressBuy Pay to set up your card vault, delivery profiles and order intents.",
    }),
  component: TermsPage,
});

function TermsPage() {
  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-10 sm:px-6">
      <Link to="/" className="text-sm font-medium underline underline-offset-4">
        Back to PressBuy Pay
      </Link>
      <h1 className="mt-6 text-3xl font-bold tracking-tight">Terms of use</h1>
      <p className="mt-2 text-sm text-muted-foreground">Plain-language summary for this test build — not legal advice.</p>
      <div className="mt-6 space-y-4 text-[15px] leading-relaxed">
        <p>
          <strong>What PressBuy Pay does.</strong> PressBuy Pay lets a signed-in PressBuy user save, once,
          the payment and delivery setup the PressBuy iPhone app needs: a card vaulted with Crossmint,
          locker and street delivery profiles, a Crossmint browser profile, and order intents (spending
          caps) for domestic and zero-FX purchases.
        </p>
        <p>
          <strong>Cards.</strong> Cards are entered only in Crossmint&apos;s hosted card form and processed
          by Crossmint. PressBuy does not receive, store or transmit your full card number, security code
          or one-time codes, and you should never type them into any other part of this site. A vaulted
          card is identified here only by its Crossmint payment-method id, card brand and last four digits.
        </p>
        <p>
          <strong>Order intents are caps, not charges.</strong> Setting an order intent authorises nothing
          by itself. When you later confirm a purchase in the PressBuy iPhone app, PressBuy may pay a
          merchant only within an approved order intent and only up to its cap. Amounts above the cap are
          not paid automatically. You can replace a cap here at any time, and remove a card or profile in
          the iPhone app.
        </p>
        <p>
          <strong>Delivery profiles.</strong> The locker and street addresses you save are sent to the
          PressBuy server and to Crossmint so a matching buyer profile can be created for checkout. Make
          sure the details are accurate — PressBuy cannot re-route a parcel sent to a wrong address.
        </p>
        <p>
          <strong>Availability.</strong> This is a test build. Features may be incomplete, and steps that
          depend on Crossmint are shown as unavailable — rather than failing silently — when Crossmint is
          not configured for this site or on the server. No real charge should be expected while it is in
          test, and saving a step that Crossmint cannot complete does not create a partial setup.
        </p>
        <p>
          <strong>Your account.</strong> PressBuy Pay works only while you are signed in with Apple or
          Google through Rork Auth. Keep your sign-in secure and sign out on shared devices. To delete
          your account and its saved PressBuy data, use Delete account in the iPhone app; that deletes your
          PressBuy profile. Cards vaulted at Crossmint are handled by Crossmint under its own terms.
        </p>
        <p>
          <strong>Changes.</strong> These terms may be updated as the service changes. The version on this
          page is the one that applies to your use of PressBuy Pay.
        </p>
      </div>
      <div className="mt-10 border-t border-dashed border-border pt-5 text-sm text-muted-foreground">
        <Link to="/privacy" className="font-medium underline underline-offset-4 hover:text-foreground">
          Privacy notice
        </Link>{" "}
        ·{" "}
        <Link to="/" className="font-medium underline underline-offset-4 hover:text-foreground">
          Back to PressBuy Pay
        </Link>
      </div>
    </main>
  );
}
