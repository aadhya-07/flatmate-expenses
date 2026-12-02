import Link from "next/link";
import { monthEndIST, monthStartIST, todayIST } from "@/lib/dates";
import { formatPaiseAsInr } from "@/lib/money";
import { cn } from "@/lib/utils";
import { getSessionUser } from "@/server/auth/session";
import {
  getHouseholdData,
  getMonthHistory,
  listExpenses,
  listSettlements,
} from "@/server/data";

// Reads the session + household data at request time: cannot be
// prerendered into the static shell under Cache Components.
export const instant = false;

function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  const params = await searchParams;
  const user = await getSessionUser();
  if (!user) return null;
  const household = await getHouseholdData(user.id);
  if (!household) return null;

  const currentMonth = todayIST().slice(0, 7);
  const selectedMonth =
    params.month && /^\d{4}-\d{2}$/.test(params.month) && params.month <= currentMonth
      ? params.month
      : null;

  let months: string[] = [];
  let history: Awaited<ReturnType<typeof getMonthHistory>> | null = null;
  let loadError: string | null = null;
  try {
    const [expenses, settlements] = await Promise.all([
      listExpenses(household.householdId, { includeDeleted: false }),
      listSettlements(household.householdId, {}),
    ]);
    const keys = new Set<string>();
    for (const e of expenses) keys.add(e.expenseDate.slice(0, 7));
    for (const s of settlements) keys.add(s.settlementDate.slice(0, 7));
    months = [...keys].sort().reverse();
    if (selectedMonth) {
      history = await getMonthHistory(
        household.householdId,
        monthStartIST(`${selectedMonth}-01`),
        monthEndIST(`${selectedMonth}-01`),
      );
    }
  } catch (e) {
    loadError = e instanceof Error ? e.message : "Something went wrong.";
  }

  const memberName = (id: string) =>
    household.members.find((m) => m.id === id)?.displayName ?? "Member";
  const balanceByMember = new Map(
    (history?.balances ?? []).map((b) => [b.memberId, b.netPositionPaise]),
  );

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-bold">History</h1>
        <p className="text-sm text-muted">{household.name} · Month history and audit trail</p>
      </header>

      {loadError ? (
        <div className="rounded-card border border-border bg-surface p-5">
          <h2 className="text-lg font-bold">Couldn&rsquo;t load History</h2>
          <p className="mt-1 text-sm text-muted">{loadError}</p>
        </div>
      ) : (
        <>
          <section className="rounded-card border border-border bg-surface p-5">
            <h2 className="font-bold">Months</h2>
            {months.length === 0 ? (
              <p className="mt-2 text-sm text-muted">No expenses or settlements yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {months.map((mk) => (
                  <li key={mk}>
                    <Link
                      href={`/history?month=${mk}`}
                      aria-current={selectedMonth === mk ? "true" : undefined}
                      className={cn(
                        "flex min-h-11 items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold",
                        selectedMonth === mk ? "bg-primary-soft text-primary" : "hover:bg-surface-muted",
                      )}
                    >
                      <span>{monthLabel(mk)}</span>
                      <span className="text-muted">View →</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {history && (
            <section className="space-y-4 rounded-card border border-border bg-surface p-5">
              <h2 className="text-lg font-bold">{monthLabel(history.month)} — read-only</h2>
              <p className="text-sm text-muted">
                Total spend {formatPaiseAsInr(history.totalSpendPaise)} · {history.expenseCount}{" "}
                expenses · {history.settlementCount} settlements
              </p>

              <div>
                <h3 className="font-semibold">Member balances at month end</h3>
                <ul className="mt-2 space-y-2 text-sm">
                  {household.members.map((m) => {
                    const net = balanceByMember.get(m.id) ?? 0;
                    return (
                      <li key={m.id} className="flex justify-between gap-2">
                        <span>
                          {m.displayName}
                          {m.id === household.myMemberId ? " (you)" : ""}
                          <span className="block text-xs text-muted">
                            Paid {formatPaiseAsInr(history.paidByMember.get(m.id) ?? 0)} · Share{" "}
                            {formatPaiseAsInr(history.shareByMember.get(m.id) ?? 0)}
                          </span>
                        </span>
                        <span
                          className={cn(
                            "font-semibold tabular-nums",
                            net > 0 ? "text-owed" : net < 0 ? "text-owe" : "text-muted",
                          )}
                        >
                          {net > 0
                            ? `↑ Owed ${formatPaiseAsInr(net)}`
                            : net < 0
                              ? `↓ Owes ${formatPaiseAsInr(-net)}`
                              : "₹0.00"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div>
                <h3 className="font-semibold">Expenses</h3>
                {history.expenses.length === 0 ? (
                  <p className="mt-1 text-sm text-muted">No expenses this month.</p>
                ) : (
                  <ul className="mt-2 space-y-2 text-sm">
                    {history.expenses.map((e) => (
                      <li key={e.id} className="flex justify-between gap-2">
                        <span>
                          <Link href={`/expenses/${e.id}`} className="font-semibold text-primary">
                            {e.description}
                          </Link>
                          <span className="block text-xs text-muted">
                            {e.expenseDate} · Paid by {memberName(e.paidByMemberId)} · {e.categoryName}
                          </span>
                        </span>
                        <span className="font-semibold tabular-nums">{formatPaiseAsInr(e.amountPaise)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="font-semibold">Settlements</h3>
                {history.settlements.length === 0 ? (
                  <p className="mt-1 text-sm text-muted">No settlements this month.</p>
                ) : (
                  <ul className="mt-2 space-y-2 text-sm">
                    {history.settlements.map((s) => (
                      <li key={s.id} className="flex justify-between gap-2">
                        <span>
                          {memberName(s.payerMemberId)} paid {memberName(s.payeeMemberId)}
                          <span className="block text-xs text-muted">
                            {s.settlementDate}
                            {s.note ? ` · ${s.note}` : ""}
                          </span>
                        </span>
                        <span className="font-semibold tabular-nums">{formatPaiseAsInr(s.amountPaise)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <p className="text-xs text-muted">
                History views do not lock records. Editing stays available from the Expenses ledger.
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
