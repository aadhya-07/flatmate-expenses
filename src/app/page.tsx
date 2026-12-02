import Link from "next/link";
import { redirect } from "next/navigation";
import { SetupNotice } from "@/components/shared/setup-notice";
import { getSessionUser } from "@/server/auth/session";
import { getActiveHousehold } from "@/server/data";
import { getBackendMode } from "@/server/mode";

// Reads the session cookie at request time: cannot be prerendered into
// the static shell under Cache Components (see Next.js auth guide).
export const instant = false;

export default async function Home() {
  if (getBackendMode() === "none") return <SetupNotice />;
  const user = await getSessionUser();
  if (!user) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col items-center justify-center gap-6 px-6 text-center">
        <p className="text-xs font-semibold tracking-[0.2em] text-muted uppercase">
          Flat 4B · Shared Notebook
        </p>
        <h1 className="text-4xl font-bold">Flatmate Expenses</h1>
        <p className="max-w-md text-muted">
          Transparent shared living expenses without the awkwardness. Split
          bills, track balances and settle up with your flatmates.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/signup"
            className="rounded-full bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground"
          >
            Sign up
          </Link>
          <Link
            href="/login"
            className="rounded-full border border-border bg-surface px-5 py-3 text-sm font-semibold"
          >
            Log in
          </Link>
        </div>
        <p className="text-xs text-muted">
          Money is integer paise. Balances are calculated, never stored.
        </p>
      </main>
    );
  }
  const household = await getActiveHousehold(user.id);
  redirect(household ? "/home" : "/onboarding");
}
