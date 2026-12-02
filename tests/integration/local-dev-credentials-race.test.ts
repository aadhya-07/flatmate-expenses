/**
 * Regression test — concurrent `ensureLocalDevCredentials` race.
 *
 * After a DB reset (Playwright global-setup) the two E2E workers'
 * first signups call ensureLocalDevCredentials() at the same time,
 * and CREATE TABLE IF NOT EXISTS is not concurrency-safe: the loser
 * used to fail with a duplicate-key error on pg_type_typname_nsp_index,
 * which surfaced as a Next.js error page (digest 509197918) on
 * /signup. The function must tolerate the race: after it returns,
 * the table exists.
 *
 * Needs a local Postgres (same test database as the Phase 3 parity
 * suite). Skips with a warning when the database is unreachable.
 */
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ensureLocalDevCredentials,
  localQuery,
} from "@/server/db/local";

const DATABASE_URL =
  process.env.LOCAL_DEV_DATABASE_URL ??
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:flatmate_test@localhost:5432/flatmate_expenses_test";

async function dbAvailable(): Promise<boolean> {
  const probe = new Client({
    connectionString: DATABASE_URL,
    connectionTimeoutMillis: 3000,
  });
  try {
    await probe.connect();
    await probe.query("select 1");
    return true;
  } catch {
    return false;
  } finally {
    await probe.end().catch(() => undefined);
  }
}

const available = await dbAvailable();
if (!available) {
  console.warn(
    `[local-dev-credentials-race] database unreachable at ${DATABASE_URL} — skipping.`,
  );
}

describe.skipIf(!available)("ensureLocalDevCredentials race", () => {
  beforeAll(() => {
    process.env.LOCAL_DEV_DATABASE_URL = DATABASE_URL;
  });

  it("survives concurrent first calls after the table is dropped", async () => {
    await localQuery(`drop table if exists public.local_dev_credentials`);
    // 8 concurrent calls — the pre-fix code failed ~1 in 3 of these.
    await expect(
      Promise.all(
        Array.from({ length: 8 }, () => ensureLocalDevCredentials()),
      ),
    ).resolves.toBeDefined();
    const rows = await localQuery<{ exists: boolean }>(
      `select to_regclass('public.local_dev_credentials') is not null as exists`,
    );
    expect(rows[0]?.exists).toBe(true);
    // A second round (table already present) is a no-op.
    await expect(ensureLocalDevCredentials()).resolves.toBeUndefined();
  });
});
