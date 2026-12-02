/**
 * Phase 3 — TypeScript ↔ SQL parity (DATA_MODEL §14).
 *
 * Runs the shared fixtures (tests/fixtures/financial-cases.json) through
 * BOTH engines and requires identical results:
 *   * allocateShares (TS) vs public.allocate_shares (SQL) — every
 *     allocation case, in allocation_order.
 *   * calculateMemberNetPositions (TS) vs public.household_balances
 *     (SQL) — every balance case, built end-to-end through the SQL
 *     transactional functions (create_household / join_household /
 *     create_expense / create_settlement) on a fresh household.
 *
 * Needs a local Postgres with the Phase 3 migrations applied:
 *   bash supabase/tests/reset_and_migrate.sh
 *   TEST_DATABASE_URL=postgres://postgres:flatmate_test@localhost:5432/flatmate_expenses_test
 * (the reset script sets the postgres password and the default URL
 * below matches it). If the database is unreachable the suite SKIPS
 * with a warning instead of failing — the authoritative database
 * suite is supabase/tests/phase3.sql, run by `pnpm test:db`.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { calculateMemberNetPositions } from "@/domains/balances";
import { allocateShares } from "@/domains/splits";
import type {
  ExpenseWithShares,
  ParticipantInput,
  SettlementInput,
} from "@/types";
import fixtures from "../fixtures/financial-cases.json";

const DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgres://postgres:flatmate_test@localhost:5432/flatmate_expenses_test";

// Fixture member names -> UUIDs (allocation cases only need stable ids).
const MEMBER_IDS: Record<string, string> = {
  aarav: "11111111-1111-1111-1111-111111111111",
  meera: "22222222-2222-2222-2222-222222222222",
  rohan: "33333333-3333-3333-3333-333333333333",
};

async function dbAvailable(): Promise<boolean> {
  const probe = new Client({ connectionString: DATABASE_URL, connectionTimeoutMillis: 3000 });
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
    `[phase3-allocation] database unreachable at ${DATABASE_URL} — ` +
      "skipping SQL parity tests (run `pnpm test:db` for the full database suite).",
  );
}

describe.skipIf(!available)("Phase 3 SQL parity", () => {
  let client: Client;

  async function asUser(userId: string): Promise<void> {
    await client.query("select set_config('app.current_user_id', $1, false)", [userId]);
  }

  async function createTestUser(displayName: string): Promise<string> {
    const id = randomUUID();
    await client.query("insert into auth.users (id, email) values ($1, $2)", [
      id,
      `${id}@example.test`,
    ]);
    await client.query("insert into public.profiles (id, display_name) values ($1, $2)", [
      id,
      displayName,
    ]);
    return id;
  }

  beforeAll(async () => {
    client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
  });

  afterAll(async () => {
    await client.end();
  });

  describe("allocate_shares (SQL) == allocateShares (TS)", () => {
    for (const c of fixtures.allocationCases) {
      it(`${c.id}: ${c.method} ${c.amountPaise} paise`, async () => {
        type FixtureParticipant = {
          memberId: string;
          allocationOrder: number;
          inputValue?: number;
        };
        const fixtureParticipants = c.participants as FixtureParticipant[];
        const tsParticipants = fixtureParticipants.map((p) => ({
          memberId: MEMBER_IDS[p.memberId] ?? p.memberId,
          allocationOrder: p.allocationOrder,
          inputValue: p.inputValue,
        })) as ParticipantInput[];
        const expected = allocateShares(c.amountPaise, c.method as never, tsParticipants).map(
          (s) => s.sharePaise,
        );
        expect(expected).toEqual(c.expectedSharesPaise);

        const sqlParticipants = fixtureParticipants.map((p) => ({
          member_id: MEMBER_IDS[p.memberId] ?? p.memberId,
          allocation_order: p.allocationOrder,
          input_value: p.inputValue ?? null,
        }));
        const res = await client.query(
          "select share_paise from public.allocate_shares($1, $2, $3::jsonb) order by allocation_order",
          [c.amountPaise, c.method, JSON.stringify(sqlParticipants)],
        );
        expect(res.rows.map((r) => Number(r.share_paise))).toEqual(c.expectedSharesPaise);
      });
    }
  });

  describe("household_balances (SQL) == calculateMemberNetPositions (TS)", () => {
    for (const c of fixtures.balanceCases) {
      it(`${c.id}`, async () => {
        // Fresh household per case, built through the SQL functions.
        const userIds: Record<string, string> = {};
        const creator = await createTestUser("Creator");
        userIds.aarav = creator;
        await asUser(creator);
        const household = await client.query(
          "select * from public.create_household($1)",
          [`Parity ${c.id}`],
        );
        const householdId: string = household.rows[0].out_household_id;
        const inviteCode: string = household.rows[0].out_invite_code;

        const memberNames = new Set<string>();
        for (const e of c.expenses) {
          memberNames.add(e.paidByMemberId);
          for (const s of e.shares) memberNames.add(s.memberId);
        }
        for (const s of c.settlements) {
          memberNames.add(s.payerMemberId);
          memberNames.add(s.payeeMemberId);
        }
        for (const name of memberNames) {
          if (name === "aarav") continue;
          const uid = await createTestUser(name);
          userIds[name] = uid;
          await asUser(uid);
          await client.query("select public.join_household($1)", [inviteCode]);
        }
        await asUser(creator);

        const members = await client.query(
          "select id, user_id from public.household_members where household_id = $1",
          [householdId],
        );
        const memberIdByUser = new Map<string, string>(
          members.rows.map((r) => [r.user_id as string, r.id as string]),
        );
        const category = await client.query(
          "select id from public.categories where household_id = $1 and name = 'Groceries'",
          [householdId],
        );
        const categoryId: string = category.rows[0].id;

        const tsExpenses: ExpenseWithShares[] = [];
        const tsSettlements: SettlementInput[] = [];
        for (const [i, e] of c.expenses.entries()) {
          const participants = e.shares.map((s, order) => ({
            member_id: memberIdByUser.get(userIds[s.memberId])!,
            allocation_order: order,
            input_value: s.sharePaise,
          }));
          await client.query(
            "select public.create_expense($1, $2, null, $3, public.today_ist(), $4, $5, 'custom_amounts', $6::jsonb)",
            [
              householdId,
              `Fixture expense ${i + 1}`,
              e.amountPaise,
              memberIdByUser.get(userIds[e.paidByMemberId])!,
              categoryId,
              JSON.stringify(participants),
            ],
          );
          tsExpenses.push({
            paidByMemberId: userIds[e.paidByMemberId],
            amountPaise: e.amountPaise,
            shares: e.shares.map((s) => ({
              memberId: userIds[s.memberId],
              sharePaise: s.sharePaise,
            })),
          });
        }
        for (const s of c.settlements) {
          await client.query(
            "select public.create_settlement($1, $2, $3, $4, public.today_ist(), null)",
            [
              householdId,
              memberIdByUser.get(userIds[s.payerMemberId])!,
              memberIdByUser.get(userIds[s.payeeMemberId])!,
              s.amountPaise,
            ],
          );
          tsSettlements.push({
            payerMemberId: userIds[s.payerMemberId],
            payeeMemberId: userIds[s.payeeMemberId],
            amountPaise: s.amountPaise,
          });
        }

        // SQL balances.
        const sql = await client.query(
          "select household_member_id, net_position_paise from public.household_balances($1)",
          [householdId],
        );
        const sqlByUser = new Map<string, number>();
        for (const row of sql.rows) {
          const userId = [...memberIdByUser.entries()].find(
            ([, mid]) => mid === row.household_member_id,
          )?.[0];
          if (userId) sqlByUser.set(userId, Number(row.net_position_paise));
        }

        // TS balances on the same fixture data.
        const ts = calculateMemberNetPositions(tsExpenses, tsSettlements);

        for (const [name, expected] of Object.entries(c.expectedNetPaise)) {
          const uid = userIds[name];
          expect(sqlByUser.get(uid)).toBe(expected);
          expect(ts.get(uid)).toBe(expected);
        }
        expect([...sqlByUser.values()].reduce((a, b) => a + b, 0)).toBe(0);
      });
    }
  });
});
