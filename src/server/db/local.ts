/**
 * Local-dev Postgres access (DEV/E2E ONLY — never in production).
 *
 * Talks directly to the local Postgres that `pnpm test:db` resets
 * (same migrations, same transactional SQL functions, same RLS
 * semantics via the auth shim's `app.current_user_id` GUC — the
 * functions derive their actor from auth.uid(), which the shim reads
 * from that GUC). This is what makes the Playwright smoke test real:
 * the UI → server actions → SQL functions → balances path is
 * exercised end-to-end without a Supabase project.
 *
 * In Supabase mode this module is never used. In production it throws.
 */
import { Pool, type PoolClient } from "pg";
import { localDatabaseUrl } from "@/server/mode";

let pool: Pool | null = null;

function assertDevOnly(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Local-dev database access is disabled in production.");
  }
}

export function getLocalPool(): Pool {
  assertDevOnly();
  const url = localDatabaseUrl();
  if (!url) {
    throw new Error(
      "Local-dev database is not configured: set LOCAL_DEV_DATABASE_URL " +
        "(see .env.example). No Supabase project is configured either.",
    );
  }
  if (!pool) {
    pool = new Pool({ connectionString: url, max: 5 });
  }
  return pool;
}

/** Run a query as a specific user (sets the auth-shim GUC first). */
export async function localQueryAsUser<T>(
  userId: string,
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = await getLocalPool().connect();
  try {
    await client.query("select set_config('app.current_user_id', $1, false)", [
      userId,
    ]);
    const res = await client.query(text, params as never[]);
    return res.rows as T[];
  } finally {
    client.release();
  }
}

/** Run a query without a user context (reads and dev-auth only). */
export async function localQuery<T>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = await getLocalPool().connect();
  try {
    const res = await client.query(text, params as never[]);
    return res.rows as T[];
  } finally {
    client.release();
  }
}

/**
 * Lazily create the dev-only credentials table. It is NOT a migration
 * and is never created in Supabase mode — it exists only so local-dev
 * signup/login can verify a password (scrypt hash, never plaintext).
 */
export async function ensureLocalDevCredentials(): Promise<void> {
  const sql = `
    create table if not exists public.local_dev_credentials (
      user_id uuid primary key references auth.users (id) on delete cascade,
      email text not null unique,
      password_hash text not null,
      created_at timestamptz not null default now()
    );
  `;
  try {
    await localQuery(sql);
  } catch (e) {
    // Concurrent-first-signup race: after a DB reset (Playwright
    // global-setup) the two workers' first signups call this at the
    // same time, and CREATE TABLE IF NOT EXISTS is not
    // concurrency-safe — the loser gets a duplicate-key error on
    // pg_type_typname_nsp_index even though the table now exists,
    // which used to surface as a Next.js error page (digest
    // 509197918) on /signup. If the table exists now, proceed;
    // otherwise rethrow the original error.
    const rows = await localQuery<{ exists: boolean }>(
      `select to_regclass('public.local_dev_credentials') is not null as exists`,
    );
    if (!rows[0]?.exists) throw e;
  }
}

/** Run `fn` with a checked-out client already scoped to `userId`. */
export async function withLocalClientAsUser<T>(
  userId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await getLocalPool().connect();
  try {
    await client.query("select set_config('app.current_user_id', $1, false)", [
      userId,
    ]);
    return await fn(client);
  } finally {
    client.release();
  }
}
