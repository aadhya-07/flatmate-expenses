/**
 * Performance seed (Phase 10, dev/E2E only — never production data).
 *
 * Creates a household "Perf Flat" with 3 members and 200 expenses
 * (equal-all, ₹100 each, spread across Nov–Dec 2026) in the test
 * database, then times the balance + ledger queries the Home and
 * Expenses pages run. The Playwright perf test logs in as the seeded
 * user and measures real page loads against this household.
 *
 * Usage:
 *   DATABASE_URL=postgres://postgres:flatmate_test@localhost:5432/flatmate_expenses_test \
 *     node scripts/seed-performance.mjs
 *
 * Credentials (dev only): perf-aarav@example.com / password123.
 * Idempotent: an existing perf household is deleted first.
 */
import { randomBytes, scryptSync } from "node:crypto";
import pg from "pg";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  process.env.LOCAL_DEV_DATABASE_URL ??
  "postgres://postgres:flatmate_test@localhost:5432/flatmate_expenses_test";

// Unique per run: deleting a seeded household would cascade into the
// append-only audit log, which rightly refuses deletes — so each run
// creates fresh identities instead. The E2E test reads the printed
// login email from stdout.
const SUFFIX = Math.random().toString(36).slice(2, 10);
const EMAIL = `perf-aarav-${SUFFIX}@example.com`;
const PASSWORD = "password123";

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

async function main() {
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query("begin");
    // Serialize concurrent seeds (Playwright runs the perf test in two
    // workers against the same database).
    await client.query("select pg_advisory_xact_lock(918273)");

    const users = [
      { email: EMAIL, name: "Perf Aarav" },
      { email: `perf-meera-${SUFFIX}@example.com`, name: "Perf Meera" },
      { email: `perf-rohan-${SUFFIX}@example.com`, name: "Perf Rohan" },
    ];
    const userIds = [];
    for (const u of users) {
      const { rows } = await client.query(
        "insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id",
        [u.email],
      );
      userIds.push(rows[0].id);
      await client.query(
        "insert into public.profiles (id, display_name) values ($1, $2)",
        [rows[0].id, u.name],
      );
    }
    await client.query(
      "insert into public.local_dev_credentials (user_id, email, password_hash) values ($1, $2, $3)",
      [userIds[0], EMAIL, hashPassword(PASSWORD)],
    );
    // The categories insert fires the audit trigger, which records
    // auth.uid() — scope the session to the seeded user first.
    await client.query("select set_config('app.current_user_id', $1, false)", [userIds[0]]);

    const { rows: hRows } = await client.query(
      "insert into public.households (name, created_by) values ($1, $2) returning id",
      [`Perf Flat ${SUFFIX}`, userIds[0]],
    );
    const householdId = hRows[0].id;
    const memberIds = [];
    for (const userId of userIds) {
      const { rows } = await client.query(
        "insert into public.household_members (household_id, user_id, status, joined_at) values ($1, $2, 'active', '2026-10-15 00:00:00+00') returning id",
        [householdId, userId],
      );
      memberIds.push(rows[0].id);
    }
    const categories = ["Groceries", "Rent", "Utilities", "Eating out", "Travel", "Other"];
    let categoryId = null;
    for (let i = 0; i < categories.length; i++) {
      const { rows } = await client.query(
        "insert into public.categories (household_id, name, icon, color, sort_order, created_by) values ($1, $2, 'category', '#64748B', $3, $4) returning id",
        [householdId, categories[i], i + 1, userIds[0]],
      );
      if (categories[i] === "Groceries") categoryId = rows[0].id;
    }

    // 200 expenses: ₹100 equal-all among 3 (3,334 / 3,333 / 3,333),
    // dates spread 2026-11-01 → 2026-12-01, payer rotates.
    const t0 = Date.now();
    for (let i = 0; i < 200; i++) {
      // November 1–30 for the first 150, then 1 December (today is
      // 2 December IST — nothing may be future-dated).
      const date = i < 150 ? `2026-11-${String(1 + (i % 30)).padStart(2, "0")}` : "2026-12-01";
      const payer = memberIds[i % 3];
      const { rows } = await client.query(
        `insert into public.expenses
           (household_id, description, amount_paise, expense_date, paid_by_member_id,
            category_id, split_method, created_by, updated_by)
         values ($1, $2, 10000, $3, $4, $5, 'equal_all', $6, $6)
         returning id`,
        [householdId, `Seeded expense ${i + 1}`, date, payer, categoryId, userIds[0]],
      );
      const expenseId = rows[0].id;
      const shares = [3334, 3333, 3333];
      for (let j = 0; j < 3; j++) {
        await client.query(
          `insert into public.expense_shares
             (expense_id, household_id, household_member_id, share_paise, allocation_order)
           values ($1, $2, $3, $4, $5)`,
          [expenseId, householdId, memberIds[j], shares[j], j],
        );
      }
    }
    const insertMs = Date.now() - t0;

    // Time the queries the Home / Expenses pages actually run.
    const b0 = Date.now();
    const balances = await client.query(
      "select * from public.household_balances($1)",
      [householdId],
    );
    const balancesMs = Date.now() - b0;
    const l0 = Date.now();
    const ledger = await client.query(
      `select id from public.expenses where household_id = $1
       order by expense_date desc, created_at desc limit 50`,
      [householdId],
    );
    const ledgerMs = Date.now() - l0;
    const zeroSum = balances.rows.reduce((s, r) => s + Number(r.net_position_paise), 0);

    await client.query("commit");
    console.log(`Seeded Perf Flat (${householdId}) with 200 expenses in ${insertMs}ms.`);
    console.log(`household_balances: ${balancesMs}ms, zero-sum check: ${zeroSum} (must be 0).`);
    console.log(`Ledger page query (50 rows): ${ledgerMs}ms, rows: ${ledger.rows.length}.`);
    console.log(`Login: ${EMAIL} / ${PASSWORD}`);
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
