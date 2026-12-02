/**
 * Runtime mode — which backend the app talks to.
 *
 * - "supabase": a real Supabase project is configured via
 *   NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY. This is
 *   the production path (Supabase Auth + RLS + RPC).
 * - "local": no Supabase project, but LOCAL_DEV_DATABASE_URL points at
 *   a local Postgres with the Phase 3 migrations applied. Development
 *   and E2E smoke tests only — see src/server/db/local.ts. NEVER
 *   enabled when NODE_ENV === "production".
 * - "none": neither is configured. Pages render a setup notice and
 *   server actions fail with a clear "not configured" error.
 */
export type BackendMode = "supabase" | "local" | "none";

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );
}

export function isLocalDevEnabled(): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    Boolean(process.env.LOCAL_DEV_DATABASE_URL)
  );
}

export function getBackendMode(): BackendMode {
  if (isSupabaseConfigured()) return "supabase";
  if (isLocalDevEnabled()) return "local";
  return "none";
}

/** Local Postgres connection string (dev/E2E only). */
export function localDatabaseUrl(): string | null {
  return process.env.LOCAL_DEV_DATABASE_URL ?? null;
}
