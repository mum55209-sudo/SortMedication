import Link from "next/link";
import { redirect } from "next/navigation";
import { loginAction } from "@/app/actions";
import { ActionForm } from "@/components/ActionForm";
import { GoogleButton } from "@/components/GoogleButton";
import { TRIAL_DAYS } from "@/lib/domain";
import { databaseConfigured, explainDatabaseError } from "@/lib/db";
import { googleProblemText } from "@/lib/google";
import { getContext } from "@/lib/session";
import { ThemeSwitch } from "@/components/ThemeSwitch";
import { savedTheme } from "@/lib/theme";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  // If the database can't be reached, still show the form (with a note)
  // instead of a blank error page.
  let loggedIn = false;
  let dbProblem: string | null = null;
  try {
    loggedIn = Boolean(await getContext());
  } catch (err) {
    dbProblem = explainDatabaseError(err) ?? "The database didn't answer.";
  }
  if (loggedIn) redirect("/inventory");
  const googleProblem = googleProblemText((await searchParams).google);
  return (
    <main className="narrow">
      <ThemeSwitch initial={await savedTheme()} className="theme-corner" />
      <p><Link href="/">← SortMed</Link></p>
      <div className="card">
        <h1>Sign in</h1>
        {!databaseConfigured() && (
          <p className="warning" role="alert">
            This site isn&apos;t connected to its database yet, so signing up and signing in won&apos;t work. The owner needs to add
            DATABASE_URL in Vercel (Settings &gt; Environment Variables) and redeploy.
          </p>
        )}
        {dbProblem && databaseConfigured() && (
          <p className="warning" role="alert">Sign-in can&apos;t reach the database right now. {dbProblem}</p>
        )}
        {googleProblem && <p className="error" role="alert">{googleProblem}</p>}
        <GoogleButton from="login" label="Sign in with Google" />
        <p className="or">or sign in with your email</p>
        <ActionForm action={loginAction}>
          <label>Email<input name="email" type="email" autoComplete="email" required /></label>
          <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
          <button type="submit">Sign in</button>
        </ActionForm>
        <p className="small muted">Forgot your password? Staff: ask your pharmacy owner to reset it. Owners: see &quot;Locked out&quot; in the README.</p>
      </div>
      <div className="card">
        <h2>No account yet?</h2>
        <p className="muted">Set up an account for your pharmacy, with Google or your email. The first {TRIAL_DAYS} days are free and no card is needed.</p>
        <Link className="button" href="/signup">Start your {TRIAL_DAYS}-day free trial</Link>
      </div>
    </main>
  );
}
