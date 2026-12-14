import { createFileRoute, Link } from "@tanstack/react-router";
import { seo } from "@/lib/seo";

export const Route = createFileRoute("/privacy")({
  head: (ctx) =>
    seo(ctx, {
      title: "Privacy — PressBuy Pay",
      description: "How PressBuy Pay handles your card and delivery details.",
    }),
  component: PrivacyPage,
});

function PrivacyPage() {
  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-10 sm:px-6">
      <Link to="/" className="text-sm font-medium underline underline-offset-4">
        Back to PressBuy Pay
      </Link>
      <h1 className="mt-6 text-3xl font-bold tracking-tight">Privacy notice</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Plain-language summary for this test build — not a substitute for a formal privacy policy.
      </p>
      <div className="mt-6 space-y-4 text-[15px] leading-relaxed">
        <p>
          <strong>Who processes cards: Crossmint.</strong> Card numbers, expiry dates and security codes
          are typed only into Crossmint&apos;s hosted card form and processed by Crossmint. They are never
          entered into PressBuy&apos;s own inputs, and PressBuy never stores or logs a full card number,
          security code or one-time code.
        </p>
        <p>
          <strong>What PressBuy stores.</strong> Crossmint payment-method and profile ids, a masked card
          summary (card brand and last four digits), your delivery-profile summaries, your browser-profile
          status, and the domestic and zero-FX spending caps you set. These are held on your PressBuy
          profile so the iPhone app can use them when you confirm a purchase.
        </p>
        <p>
          <strong>Delivery details.</strong> The name, email, phone and address you enter for a Parcel
          Locker / PO Box profile or a street fallback are sent to the PressBuy server and then to
          Crossmint to create the matching buyer profile. They are used only for delivery setup and
          checkout with merchants you approve.
        </p>
        <p>
          <strong>Sign-in.</strong> Sign-in is provided by Rork Auth (Apple or Google). Your sign-in
          tokens are kept in this browser&apos;s local storage so you stay signed in, and your access token
          is sent to the PressBuy server when you save a step. Signing out clears those tokens.
        </p>
        <p>
          <strong>What we do not do.</strong> We do not sell this setup data, and we do not send your card
          details to any model or analytics tool. Card data stays with Crossmint; PressBuy receives only
          the ids and masked summary described above.
        </p>
        <p>
          <strong>How to delete.</strong> Use Delete account in the iPhone app. That deletes your PressBuy
          data, including saved profiles and caps. Cards vaulted at Crossmint remain governed by
          Crossmint&apos;s terms and can be removed with Crossmint. Your Apple or Google sign-in itself is
          managed by Apple or Google and is not deleted by deleting your PressBuy account.
        </p>
        <p>
          <strong>Questions.</strong> Because this is a test build, raise questions through the PressBuy
          iPhone app support route rather than sending card details by email or chat — never send a full
          card number through any support channel.
        </p>
      </div>
      <div className="mt-10 border-t border-dashed border-border pt-5 text-sm text-muted-foreground">
        <Link to="/terms" className="font-medium underline underline-offset-4 hover:text-foreground">
          Terms of use
        </Link>{" "}
        ·{" "}
        <Link to="/" className="font-medium underline underline-offset-4 hover:text-foreground">
          Back to PressBuy Pay
        </Link>
      </div>
    </main>
  );
}
