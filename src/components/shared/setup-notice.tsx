import Link from "next/link";

/** Shown when no backend is configured (no Supabase project and no
 * local-dev database). The app cannot sign anyone in yet — this page
 * says exactly what is still needed instead of failing obscurely. */
export function SetupNotice() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col items-start justify-center gap-4 px-6">
      <p className="text-xs font-semibold tracking-[0.2em] text-muted uppercase">
        Flatmate Expenses · Setup needed
      </p>
      <h1 className="text-2xl font-bold">No backend connected yet</h1>
      <p className="text-muted">
        Sign-in, households and expenses need a backend. Pick one:
      </p>
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>
          <strong>Supabase (production path):</strong> create a Supabase
          project, apply the migrations in{" "}
          <code className="rounded bg-surface-muted px-1">supabase/migrations/</code>,
          then set{" "}
          <code className="rounded bg-surface-muted px-1">NEXT_PUBLIC_SUPABASE_URL</code>{" "}
          and{" "}
          <code className="rounded bg-surface-muted px-1">NEXT_PUBLIC_SUPABASE_ANON_KEY</code>{" "}
          in <code className="rounded bg-surface-muted px-1">.env.local</code>.
        </li>
        <li>
          <strong>Local dev (smoke tests):</strong> run{" "}
          <code className="rounded bg-surface-muted px-1">pnpm test:db</code>{" "}
          to build the local Postgres, then set{" "}
          <code className="rounded bg-surface-muted px-1">LOCAL_DEV_DATABASE_URL</code>{" "}
          (see <code className="rounded bg-surface-muted px-1">.env.example</code>).
        </li>
      </ol>
      <p className="text-sm text-muted">
        Full setup instructions are in the README. Nothing here is a
        demo — balances and expenses are always calculated from real
        records, so there is no fake signed-in state.
      </p>
      <Link href="/login" className="text-sm font-semibold text-primary">
        Try the login page →
      </Link>
    </main>
  );
}
