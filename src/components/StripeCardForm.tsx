"use client";

// Stripe's embedded card form, shown inside Settings > Subscription.
// The card fields live in a Stripe iframe, so card numbers never reach SortMed.
// After paying, Stripe sends the owner back to /settings/billing?checkout=...,
// where the page confirms the subscription with Stripe.

import { useEffect, useRef, useState } from "react";

type CheckoutFormSdk = {
  createForm: (options?: object) => { mount: (selector: string | HTMLElement) => void; on: (event: string, cb: (e: unknown) => void) => void; destroy?: () => void };
  loadActions: () => Promise<{ type: string; actions?: { confirm: (opts: object) => Promise<unknown> }; error?: { message?: string } }>;
};
type StripeJs = { initCheckoutFormSdk: (opts: object) => CheckoutFormSdk };
declare global {
  interface Window {
    Stripe?: (key: string) => StripeJs;
  }
}

// Stripe requires Stripe.js to be loaded from js.stripe.com, never bundled.
const SCRIPT = "https://js.stripe.com/dahlia/stripe.js";

function loadStripeJs(): Promise<void> {
  if (window.Stripe) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let tag = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT}"]`);
    if (!tag) {
      tag = document.createElement("script");
      tag.src = SCRIPT;
      document.head.appendChild(tag);
    }
    tag.addEventListener("load", () => resolve());
    tag.addEventListener("error", () => reject(new Error("Couldn't load Stripe. Check your internet connection and try again.")));
  });
}

// Matches the look set in Stripe's Checkout Studio, with SortMed's teal.
const appearance = {
  theme: "stripe",
  labels: "auto",
  inputs: "spaced",
  variables: {
    borderRadius: "4px",
    colorBackground: "#ffffff",
    colorDanger: "#df1b41",
    colorPrimary: "#0f6e66",
    colorSuccess: "#00c853",
    colorText: "#30313d",
    fontFamily: "default",
    fontSizeBase: "16px",
    spacingUnit: "4px",
  },
};

export function StripeCardForm({
  publishableKey,
  getClientSecret,
}: {
  publishableKey: string;
  getClientSecret: () => Promise<{ clientSecret?: string; error?: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !box.current) return;
    let cancelled = false;
    let form: ReturnType<CheckoutFormSdk["createForm"]> | null = null;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        await loadStripeJs();
        const result = await getClientSecret();
        if (cancelled) return;
        if (!result.clientSecret) throw new Error(result.error ?? "Couldn't start the payment form.");
        const stripe = window.Stripe!(publishableKey);
        const checkout = stripe.initCheckoutFormSdk({ clientSecret: result.clientSecret, appearance });
        form = checkout.createForm({ layout: "expanded" });
        form.mount(box.current!);
        setLoading(false);
        const loaded = await checkout.loadActions();
        if (loaded.type !== "success" || !loaded.actions) throw new Error(loaded.error?.message ?? "Couldn't load the payment form.");
        const actions = loaded.actions;
        form.on("confirm", async (event) => {
          try {
            await actions.confirm({ formConfirmEvent: event });
          } catch (err) {
            console.error("Payment confirmation error:", err);
            setError(err instanceof Error ? err.message : "The payment didn't go through. Please try again.");
          }
        });
      } catch (err) {
        if (!cancelled) {
          setLoading(false);
          setError(err instanceof Error ? err.message : "Couldn't start the payment form.");
        }
      }
    })();
    return () => {
      cancelled = true;
      form?.destroy?.();
    };
  }, [open, publishableKey, getClientSecret]);

  if (!open) {
    return (
      <div className="actions">
        <button type="button" onClick={() => setOpen(true)}>Subscribe with card</button>
      </div>
    );
  }
  return (
    <div className="stack">
      {loading && <p className="muted">Loading the secure card form…</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div ref={box} className="stripe-form" />
      <div className="actions">
        <button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}
