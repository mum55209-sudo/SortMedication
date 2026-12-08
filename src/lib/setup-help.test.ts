// Tests for sample data, sign-in after the trial, friendly database errors
// and the Stripe setup check. Run with: npm test

import { afterEach, describe, expect, it, vi } from "vitest";
import { contextForUser, createPharmacyAccount, verifyLogin, type Ctx } from "./accounts";
import { checkStripeSetup, createEmbeddedCheckout, embeddedFormKey } from "./billing";
import { explainDatabaseError, one, query } from "./db";
import { UserError } from "./errors";
import { listPrescriptions } from "./prescriptions";
import { loadSampleData } from "./sample-data";
import { dashboard, listInventory } from "./stock";

async function newPharmacy(email: string): Promise<Ctx> {
  await createPharmacyAccount({ pharmacyName: "Demo Pharmacy", ownerName: "Owner", email, password: "password123" });
  return contextForUser(await verifyLogin(email, "password123"), null);
}

describe("sample data", () => {
  it("fills an empty pharmacy, once", async () => {
    const ctx = await newPharmacy("sample@example.com");
    await loadSampleData(ctx);
    const rows = await listInventory(ctx, {});
    expect(rows.length).toBe(9);
    expect((await listInventory(ctx, { filter: "expired" })).length).toBe(1);
    expect((await listInventory(ctx, { filter: "controlled" })).length).toBe(1);
    expect((await listPrescriptions(ctx, {})).length).toBe(3);
    await expect(dashboard(ctx)).resolves.toBeTruthy();
    await expect(loadSampleData(ctx)).rejects.toThrow(/empty pharmacy/);
  });

  it("isn't allowed once the trial has ended", async () => {
    const ctx = await newPharmacy("sample-late@example.com");
    await query("UPDATE pharmacies SET trial_ends_at = now() - interval '1 day' WHERE id = $1", [ctx.pharmacy.id]);
    const late = await contextForUser(ctx.user, null);
    await expect(loadSampleData(late)).rejects.toThrow(/read-only/);
  });
});

describe("after the free trial", () => {
  it("the owner can still sign in, read-only", async () => {
    const ctx = await newPharmacy("expired@example.com");
    await query("UPDATE pharmacies SET trial_ends_at = now() - interval '3 days' WHERE id = $1", [ctx.pharmacy.id]);
    const user = await verifyLogin("expired@example.com", "password123");
    const later = await contextForUser(user, null);
    expect(later.writable).toBe(false);
    expect(await one("SELECT 1 FROM users WHERE id = $1", [user.id])).toBeTruthy();
  });
});

describe("explainDatabaseError", () => {
  it("explains a paused or unreachable database", () => {
    expect(explainDatabaseError(new Error("connect ETIMEDOUT 1.2.3.4:6543"))).toMatch(/Restore/);
    expect(explainDatabaseError(new Error("getaddrinfo ENOTFOUND db.x.supabase.co"))).toMatch(/paused/);
    expect(explainDatabaseError(new Error("password authentication failed for user"))).toMatch(/password/);
  });
  it("leaves other errors alone", () => {
    expect(explainDatabaseError(new UserError("That email and password don't match"))).toBeNull();
    expect(explainDatabaseError(new Error("duplicate key"))).toBeNull();
  });
});

describe("Stripe setup check", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID", "STRIPE_WEBHOOK_SECRET", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"]) delete process.env[k];
  });
  const url = "https://sort-medi.vercel.app/api/stripe/webhook";

  it("spots common mix-ups without calling Stripe", async () => {
    process.env.STRIPE_SECRET_KEY = "pk_test_abc";
    expect((await checkStripeSetup(url))[0].note).toMatch(/publishable/);
  });

  it("checks the key, price, portal and webhook with Stripe", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_abc";
    process.env.STRIPE_PRICE_ID = "prod_123";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_1";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) => {
        if (u.endsWith("/balance")) return Response.json({});
        if (u.includes("/billing_portal/configurations")) return Response.json({ data: [] });
        if (u.includes("/webhook_endpoints"))
          return Response.json({ data: [{ url, status: "enabled", enabled_events: ["checkout.session.completed"] }] });
        return Response.json({}, { status: 404 });
      }),
    );
    const rows = await checkStripeSetup(url);
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(byName["Stripe secret key"].ok).toBe(true);
    expect(byName["Stripe price"].note).toMatch(/product ID/);
    expect(byName["Stripe customer portal"].ok).toBe(false);
    expect(byName["Stripe webhook"].note).toMatch(/customer.subscription.deleted/);
    expect(byName["Stripe webhook secret"].ok).toBe(true);
  });

  it("says when everything is ready", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_abc";
    process.env.STRIPE_PRICE_ID = "price_123";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_1";
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = "pk_test_abc";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) => {
        if (u.endsWith("/balance")) return Response.json({});
        if (u.includes("/prices/")) return Response.json({ active: true, livemode: false, unit_amount: 8000, currency: "usd", recurring: { interval: "month" } });
        if (u.includes("/billing_portal/configurations")) return Response.json({ data: [{ active: true }] });
        return Response.json({ data: [{ url, status: "enabled", enabled_events: ["*"] }] });
      }),
    );
    const rows = await checkStripeSetup(url);
    expect(rows.every((r) => r.ok)).toBe(true);
    expect(rows.find((r) => r.name === "Stripe price")!.note).toMatch(/80.00 USD every month/);
  });
});

describe("embedded card form", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"]) delete process.env[k];
  });

  it("only shows when the publishable key is set", () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_abc";
    process.env.STRIPE_PRICE_ID = "price_123";
    expect(embeddedFormKey()).toBeNull();
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = "pk_test_abc";
    expect(embeddedFormKey()).toBe("pk_test_abc");
  });

  it("asks Stripe for a ui_mode=form checkout and returns its client secret", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_abc";
    process.env.STRIPE_PRICE_ID = "price_123";
    const fetchMock = vi.fn(async () => Response.json({ client_secret: "cs_test_1_secret_x" }));
    vi.stubGlobal("fetch", fetchMock);
    const pharmacy = { id: "ph1", name: "Rx", trial_ends_at: new Date(Date.now() + 10 * 86_400_000) };
    expect(await createEmbeddedCheckout(pharmacy, "o@example.com", "https://sort-medi.vercel.app/")).toBe("cs_test_1_secret_x");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["Stripe-Version"]).toBe("2026-03-25.dahlia");
    const body = new URLSearchParams(String(init.body));
    expect(body.get("ui_mode")).toBe("form");
    expect(body.get("mode")).toBe("subscription");
    expect(body.get("line_items[0][price]")).toBe("price_123");
    expect(body.get("integration_identifier")).toBe("custom_embedded_web_0001");
    expect(body.get("payment_method_collection")).toBe("always");
    expect(body.get("return_url")).toBe("https://sort-medi.vercel.app/settings/billing?checkout={CHECKOUT_SESSION_ID}");
    expect(body.get("success_url")).toBeNull();
    expect(body.get("client_reference_id")).toBe("ph1");
    expect(body.get("subscription_data[trial_end]")).toBeTruthy();
  });
});
