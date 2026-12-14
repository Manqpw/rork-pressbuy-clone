import { useRef, useState } from "react";
import {
  CrossmintPaymentMethodManagement,
  CrossmintProvider,
  type CrossmintPaymentMethod,
  type CrossmintPaymentMethodManagementRef,
} from "@crossmint/client-sdk-react-ui";
import { Button } from "@/components/ui/button";

export interface VaultedCard {
  paymentMethodId: string;
  cardBrand: string;
  cardLast4: string;
}

/** Small interface the order-intent forms depend on; Crossmint is the implementation behind it. */
export interface CardVaultProps {
  jwt: string;
  clientApiKey: string | undefined;
  disabled?: boolean;
  onVaulted: (card: VaultedCard) => void;
}

export const CROSSMINT_CLIENT_KEY_MISSING_MESSAGE =
  "Card vaulting needs the Crossmint client key; ask the site owner to add it";

export function CardVault({ jwt, clientApiKey, disabled = false, onVaulted }: CardVaultProps) {
  const ref = useRef<CrossmintPaymentMethodManagementRef>(null);
  const [ready, setReady] = useState(false);
  const [complete, setComplete] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<VaultedCard | null>(null);

  if (!clientApiKey) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-background px-4 py-4 text-sm text-muted-foreground" role="status">
        {CROSSMINT_CLIENT_KEY_MISSING_MESSAGE}. The rest of this page still works.
      </div>
    );
  }

  function handleSelected(method: CrossmintPaymentMethod) {
    if (method.type !== "card") {
      setError("That payment method is not a card. Please add a card instead.");
      return;
    }
    const card: VaultedCard = {
      paymentMethodId: method.paymentMethodId,
      cardBrand: method.card.brand,
      cardLast4: method.card.last4,
    };
    setSaved(card);
    setError(null);
    onVaulted(card);
  }

  async function submit() {
    setSubmitting(true);
    setError(null);
    try {
      const result = await ref.current?.submit();
      if (!result) {
        setError("The card form is not ready yet. Please wait a moment and try again.");
        return;
      }
      if (result.status === "saved" || result.status === "selected") {
        handleSelected(result.paymentMethod);
      } else if (result.status === "superseded") {
        setError("That card form was replaced. Please review the card details and try again.");
      } else {
        setError(result.message || "Crossmint could not save that card. Please check the details and try again.");
      }
    } catch {
      setError("Crossmint could not save that card right now. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <CrossmintProvider apiKey={clientApiKey}>
      <div className="rounded-2xl border border-border bg-background px-4 py-4">
        <CrossmintPaymentMethodManagement
          ref={ref}
          jwt={jwt}
          allowedModes={["new"]}
          allowedPaymentMethodTypes={["card"]}
          onReady={() => setReady(true)}
          onChange={(event) => {
            setComplete(event.complete);
            setError(null);
          }}
          onPaymentMethodSelected={handleSelected}
        />
        {saved ? (
          <p className="mt-3 text-sm font-medium text-success" role="status">
            Card vaulted: {saved.cardBrand} ••{saved.cardLast4}. Now set the spending cap below and save the order intent.
          </p>
        ) : (
          <Button type="button" className="mt-4 w-full sm:w-auto" disabled={disabled || !ready || !complete || submitting} onClick={() => void submit()}>
            {submitting ? "Vaulting card…" : "Vault this card with Crossmint"}
          </Button>
        )}
        {error ? (
          <p className="mt-3 text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        <p className="mt-3 text-xs text-muted-foreground">
          Card numbers are entered only in Crossmint&apos;s hosted form. PressBuy receives a payment-method id, the card brand and the last four digits.
        </p>
      </div>
    </CrossmintProvider>
  );
}
