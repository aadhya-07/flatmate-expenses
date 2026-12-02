/**
 * Phase 4–5 Playwright global setup: reset the local Postgres test
 * database and re-apply the Phase 3 migrations before the suite runs.
 * Runs against the LOCAL dev backend only (never a real Supabase project).
 */
import { execSync } from "node:child_process";

/**
 * Phase 4–5 Playwright global setup: reset the local Postgres test
 * database and re-apply the Phase 3 migrations before the suite runs.
 * Runs against the LOCAL dev backend only (never a real Supabase project).
 * Playwright invokes this with cwd = the app directory.
 */
export default function globalSetup(): void {
  execSync("bash supabase/tests/reset_and_migrate.sh", {
    cwd: process.cwd(),
    stdio: "inherit",
    env: {
      ...process.env,
      DATABASE_URL:
        process.env.LOCAL_DEV_DATABASE_URL ??
        "postgres://postgres:flatmate_test@localhost:5432/flatmate_expenses_test",
    },
  });
}
