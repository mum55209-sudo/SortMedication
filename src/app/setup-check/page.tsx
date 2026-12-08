// A plain checklist of the website's settings, so the owner can see what's
// missing without reading logs. It only says whether each setting is there
// (never its value), plus the exact Google redirect address to copy.

import { headers } from "next/headers";
import Link from "next/link";
import { databaseConfigured, explainDatabaseError, query } from "@/lib/db";
import { callbackUrl, googleConfigured } from "@/lib/google";
import { checkStripeSetup, WEBHOOK_EVENTS } from "@/lib/billing";

export const dynamic = "force-dynamic";

async function databaseWorks(): Promise<{ ok: boolean; note: string }> {
  if (!databaseConfigured()) return { ok: false, note: "DATABASE_URL isn't set in Vercel." };
  try {
    await query("SELECT 1");
    return { ok: true, note: "Connected to the database." };
  } catch (err) {
    return {
      ok: false,
      note: explainDatabaseError(err) ?? "DATABASE_URL is set but the database didn't answer. Copy it again from Supabase > Connect > Transaction pooler.",
    };
  }
}

export default async function SetupCheck() {
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
  const db = await databaseWorks();
  const webhookUrl = `${(process.env.APP_URL || origin).replace(/\/+$/, "")}/api/stripe/webhook`;
  const stripeRows = await checkStripeSetup(webhookUrl).catch(() => [
    { name: "Card payments (Stripe)", ok: false, note: "Couldn't check Stripe just now. Reload in a minute." },
  ]);
  const rows: { name: string; ok: boolean; note: string }[] = [
    { name: "Database (sign up and sign in)", ...db },
    {
      name: "Google sign-in keys",
      ok: googleConfigured(),
      note: googleConfigured() ? "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set." : "Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Vercel.",
    },
    {
      name: "Website address (APP_URL)",
      ok: Boolean(process.env.APP_URL),
      note: process.env.APP_URL ? `Set to ${process.env.APP_URL}` : "Add APP_URL in Vercel: your main address, like https://sort-medi.vercel.app",
    },
    {
      name: "Ask AI (Gemini key)",
      ok: Boolean(process.env.GEMINI_API_KEY),
      note: process.env.GEMINI_API_KEY ? "GEMINI_API_KEY is set." : "Add GEMINI_API_KEY in Vercel (optional).",
    },
    ...stripeRows,
  ];
  return (
    <main className="narrow">
      <p><Link href="/">← SortMed</Link></p>
      <div className="card">
        <h1>Setup check</h1>
        <p className="muted">Which settings this website has. After changing anything in Vercel, redeploy and reload this page.</p>
        <table>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name}>
                <td className="nowrap">{r.ok ? "✅" : "❌"}</td>
                <td><strong>{r.name}</strong><br /><span className="small muted">{r.note}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        <h2>Google redirect address</h2>
        <p className="small">Paste this exactly into Google Cloud &gt; Google Auth Platform &gt; Clients &gt; your client &gt; Authorized redirect URIs:</p>
        <p><code>{callbackUrl(origin)}</code></p>
        <h2>Stripe webhook address</h2>
        <p className="small">Paste this into Stripe &gt; Developers &gt; Webhooks &gt; Add destination (endpoint URL):</p>
        <p><code>{webhookUrl}</code></p>
        <p className="small">Events to choose: {WEBHOOK_EVENTS.join(", ")}.</p>
      </div>
    </main>
  );
}
