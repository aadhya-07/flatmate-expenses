import Link from "next/link";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { addMonthsIST, monthStartIST, todayIST } from "@/lib/dates";
import { formatPaiseAsInr } from "@/lib/money";
import { cn } from "@/lib/utils";
import { getSessionUser } from "@/server/auth/session";
import {
  getBalances,
  getBudgets,
  getHouseholdData,
  listExpenses,
} from "@/server/data";

// Reads the session + household data at request time: cannot be
// prerendered into the static shell under Cache Components.
export const instant = false;

const DONUT_COLORS = ["#4b47c9", "#1a7f54", "#b93a26", "#8f5a00", "#6b6a66", "#9a98f5"];

function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function shortMonth(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", {
    month: "short",
    timeZone: "UTC",
  });
}

/** Donut segments as SVG circle strokes (no chart library, PRD §5.7). */
function Donut({ segments, total }: { segments: Array<{ label: string; value: number; color: string }>; total: number }) {
  const r = 70;
  const circumference = 2 * Math.PI * r;
  // Offsets are computed up front (not reassigned during render).
  const arcs = segments.reduce<Array<{ label: string; color: string; dash: number; offset: number }>>(
    (acc, s) => {
      const frac = total > 0 ? s.value / total : 0;
      const dash = frac * circumference;
      const offset = acc.length === 0 ? 0 : acc[acc.length - 1].offset + acc[acc.length - 1].dash;
      return [...acc, { label: s.label, color: s.color, dash, offset }];
    },
    [],
  );
  return (
    <div className="flex items-center gap-4">
      <svg width="180" height="180" viewBox="0 0 180 180" role="img" aria-label="Spending by category">
        <circle cx="90" cy="90" r={r} fill="none" stroke="var(--color-surface-muted)" strokeWidth="24" />
        {arcs.map((a) => (
          <circle
            key={a.label}
            cx="90"
            cy="90"
            r={r}
            fill="none"
            stroke={a.color}
            strokeWidth="24"
            strokeDasharray={`${a.dash} ${circumference - a.dash}`}
            strokeDashoffset={-a.offset}
            transform="rotate(-90 90 90)"
          />
        ))}
        <text x="90" y="86" textAnchor="middle" className="fill-foreground text-lg font-bold">
          {formatPaiseAsInr(total)}
        </text>
        <text x="90" y="106" textAnchor="middle" className="fill-muted text-xs">
          {segments.length} categor{segments.length === 1 ? "y" : "ies"}
        </text>
      </svg>
      <ul className="flex-1 space-y-2 text-sm">
        {segments.map((s) => (
          <li key={s.label} className="flex items-center gap-2">
            <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
            <span className="flex-1">{s.label}</span>
            <span className="font-semibold tabular-nums">{formatPaiseAsInr(s.value)}</span>
            <span className="w-10 text-right text-muted tabular-nums">
              {total > 0 ? `${Math.round((s.value / total) * 100)}%` : "0%"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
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
  let month = params.month ?? currentMonth;
  if (!/^\d{4}-\d{2}$/.test(month) || month > currentMonth) month = currentMonth;
  const monthStart = monthStartIST(`${month}-01`);
  const prevMonth = addMonthsIST(`${month}-01`, -1).slice(0, 7);
  const nextMonth = addMonthsIST(`${month}-01`, 1).slice(0, 7);
  const isCurrentMonth = month === currentMonth;

  let data: {
    monthExpenses: Awaited<ReturnType<typeof listExpenses>>;
    allExpenses: Awaited<ReturnType<typeof listExpenses>>;
    balances: Awaited<ReturnType<typeof getBalances>>;
    budgets: Awaited<ReturnType<typeof getBudgets>>;
  } | null = null;
  let loadError: string | null = null;
  try {
    const [monthExpenses, allExpenses, balances, budgets] = await Promise.all([
      listExpenses(household.householdId, { month }),
      listExpenses(household.householdId, {}),
      getBalances(household.householdId),
      getBudgets(household.householdId, monthStart),
    ]);
    data = { monthExpenses, allExpenses, balances, budgets };
  } catch (e) {
    loadError = e instanceof Error ? e.message : "Something went wrong.";
  }

  const balanceByMember = new Map(
    (data?.balances.balances ?? []).map((b) => [b.memberId, b.netPositionPaise]),
  );

  // Category donut for the selected month (full expense amounts).
  const byCategory = new Map<string, { name: string; total: number }>();
  for (const e of data?.monthExpenses ?? []) {
    const entry = byCategory.get(e.categoryId) ?? { name: e.categoryName, total: 0 };
    entry.total += e.amountPaise;
    byCategory.set(e.categoryId, entry);
  }
  const monthTotal = (data?.monthExpenses ?? []).reduce((s, e) => s + e.amountPaise, 0);
  const segments = [...byCategory.values()]
    .sort((a, b) => b.total - a.total)
    .map((c, i) => ({ label: c.name, value: c.total, color: DONUT_COLORS[i % DONUT_COLORS.length] }));

  // 6-month trend (last six months including the current one).
  const trendMonths = Array.from({ length: 6 }, (_, i) =>
    addMonthsIST(`${currentMonth}-01`, i - 5).slice(0, 7),
  );
  const trendTotals = trendMonths.map((mk) =>
    (data?.allExpenses ?? [])
      .filter((e) => e.expenseDate.startsWith(mk))
      .reduce((s, e) => s + e.amountPaise, 0),
  );
  const trendMax = Math.max(1, ...trendTotals);
  const trendAvg = Math.round(trendTotals.reduce((s, v) => s + v, 0) / 6);

  // Member contribution for the selected month.
  const paidByMember = new Map<string, number>();
  const shareByMember = new Map<string, number>();
  for (const e of data?.monthExpenses ?? []) {
    paidByMember.set(e.paidByMemberId, (paidByMember.get(e.paidByMemberId) ?? 0) + e.amountPaise);
    for (const s of e.shares) {
      shareByMember.set(s.memberId, (shareByMember.get(s.memberId) ?? 0) + s.sharePaise);
    }
  }

  // Budget vs actual (full expense amounts, DATA_MODEL §4.17).
  const spentByCategory = new Map<string, number>();
  for (const e of data?.monthExpenses ?? []) {
    spentByCategory.set(e.categoryId, (spentByCategory.get(e.categoryId) ?? 0) + e.amountPaise);
  }

  return (
    <div className="space-y-4">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Reports</h1>
          <p className="text-sm text-muted">{household.name} · Shared notebook</p>
        </div>
        <div className="flex items-center gap-1">
          <Link
            href={`/reports?month=${prevMonth}`}
            aria-label="Previous month"
            className="flex size-9 items-center justify-center rounded-lg hover:bg-surface-muted"
          >
            <ChevronLeft className="size-5" />
          </Link>
          <span className="min-w-32 text-center text-sm font-semibold">{monthLabel(month)}</span>
          {isCurrentMonth ? (
            <span className="flex size-9 items-center justify-center rounded-lg text-muted/40" aria-hidden>
              <ChevronRight className="size-5" />
            </span>
          ) : (
            <Link
              href={`/reports?month=${nextMonth}`}
              aria-label="Next month"
              className="flex size-9 items-center justify-center rounded-lg hover:bg-surface-muted"
            >
              <ChevronRight className="size-5" />
            </Link>
          )}
        </div>
      </header>

      {data ? (
        <div className="space-y-6">
          {data.monthExpenses.length === 0 ? (
            <p className="rounded-card border border-dashed border-border p-5 text-center text-sm text-muted">
              Add some expenses to see reports — new entries, split adjustments and settlement payments
              sync here in real time.
            </p>
          ) : (
            <>
              <section className="rounded-card border border-border bg-surface p-5">
                <h2 className="font-bold">Total household spend {formatPaiseAsInr(monthTotal)}</h2>
                <p className="text-xs text-muted">
                  {monthLabel(month)} · {household.members.length} members
                </p>
                <div className="mt-4">
                  <Donut segments={segments} total={monthTotal} />
                </div>
              </section>

              <section className="rounded-card border border-border bg-surface p-5">
                <h2 className="font-bold">6-month trend</h2>
                <p className="text-xs text-muted">
                  Monthly spending overview · Avg: {formatPaiseAsInr(trendAvg)}
                </p>
                <div className="mt-4 flex items-end gap-2" role="img" aria-label="Six month spending trend">
                  {trendMonths.map((mk, i) => (
                    <div key={mk} className="flex flex-1 flex-col items-center gap-1">
                      <span className="text-[11px] font-semibold tabular-nums">
                        {trendTotals[i] > 0 ? `₹${Math.round(trendTotals[i] / 1000)}k` : "₹0"}
                      </span>
                      <div
                        className={cn(
                          "w-full rounded-t-lg",
                          mk === currentMonth ? "bg-primary" : "bg-surface-muted",
                        )}
                        style={{ height: `${Math.max(4, Math.round((trendTotals[i] / trendMax) * 120))}px` }}
                      />
                      <span className="text-[11px] text-muted">
                        {shortMonth(mk)}
                        {mk === currentMonth ? " · now" : ""}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="rounded-card border border-border bg-surface p-5">
                <h2 className="font-bold">Member contribution</h2>
                <table className="mt-3 w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted uppercase">
                      <th className="py-2 font-semibold">Member</th>
                      <th className="py-2 text-right font-semibold">Paid</th>
                      <th className="py-2 text-right font-semibold">Share</th>
                      <th className="py-2 text-right font-semibold">Net position</th>
                    </tr>
                  </thead>
                  <tbody>
                    {household.members.map((m) => {
                      const net = balanceByMember.get(m.id) ?? 0;
                      return (
                        <tr key={m.id} className="border-t border-border">
                          <td className="py-2 font-semibold">
                            {m.displayName}
                            {m.id === household.myMemberId ? " (you)" : ""}
                          </td>
                          <td className="py-2 text-right tabular-nums">
                            {formatPaiseAsInr(paidByMember.get(m.id) ?? 0)}
                          </td>
                          <td className="py-2 text-right tabular-nums">
                            {formatPaiseAsInr(shareByMember.get(m.id) ?? 0)}
                          </td>
                          <td
                            className={cn(
                              "py-2 text-right font-semibold tabular-nums",
                              net > 0 ? "text-owed" : net < 0 ? "text-owe" : "text-muted",
                            )}
                          >
                            {net > 0
                              ? `↑ Owed ${formatPaiseAsInr(net)}`
                              : net < 0
                                ? `↓ Owes ${formatPaiseAsInr(-net)}`
                                : "₹0.00"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <p className="mt-2 text-xs text-muted">
                  Net position is cumulative across all months. Settlement transfers update automatically when
                  payments are marked complete.
                </p>
              </section>

              {data.budgets.length > 0 && (
                <section className="rounded-card border border-border bg-surface p-5">
                  <h2 className="font-bold">Budget vs actual — caps set for {monthLabel(month)}</h2>
                  <ul className="mt-3 space-y-4">
                    {data.budgets.map((b) => {
                      const spent = spentByCategory.get(b.categoryId) ?? 0;
                      const pct = b.capPaise === 0 ? 0 : Math.round((spent / b.capPaise) * 100);
                      const over = spent > b.capPaise;
                      const near = !over && pct >= 80;
                      return (
                        <li key={b.id}>
                          <div className="flex justify-between text-sm">
                            <span className="font-semibold">{b.categoryName}</span>
                            <span className="tabular-nums">
                              Spent {formatPaiseAsInr(spent)} of {formatPaiseAsInr(b.capPaise)} · {pct}%
                            </span>
                          </div>
                          <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-muted">
                            <div
                              className={cn(
                                "h-full rounded-full",
                                over ? "bg-owe" : near ? "bg-warning" : "bg-primary",
                              )}
                              style={{ width: `${Math.min(pct, 100)}%` }}
                            />
                          </div>
                          <p className={cn("mt-1 text-xs", over ? "font-semibold text-owe" : "text-muted")}>
                            {over
                              ? `Over by ${formatPaiseAsInr(spent - b.capPaise)}`
                              : `Remaining ${formatPaiseAsInr(b.capPaise - spent)}`}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mt-3 text-xs text-muted">
                    &lt;80% Healthy · 80–100% Near cap · &gt;100% Over
                  </p>
                </section>
              )}
            </>
          )}

          <section className="rounded-card border border-border bg-surface p-5">
            <h2 className="font-bold">Export data — .CSV format</h2>
            <p className="text-sm text-muted">
              Expenses, shares and settlements as separate files. Recomputing balances from these files
              reproduces the in-app balances.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {(
                [
                  ["expenses", "Export expenses CSV"],
                  ["shares", "Export shares CSV"],
                  ["settlements", "Export settlements CSV"],
                ] as const
              ).map(([kind, label]) => (
                <a
                  key={kind}
                  href={`/api/export?kind=${kind}&from=${monthStart}&to=${month}-31`}
                  download
                  className="flex min-h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground"
                >
                  <Download className="size-4" /> {label}
                </a>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted">
              These links export the selected month. For all time, use the same links without the date range.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {(
                [
                  ["expenses", "All-time expenses"],
                  ["shares", "All-time shares"],
                  ["settlements", "All-time settlements"],
                ] as const
              ).map(([kind, label]) => (
                <a
                  key={kind}
                  href={`/api/export?kind=${kind}`}
                  download
                  className="flex min-h-9 items-center rounded-lg border border-border px-3 text-xs font-semibold"
                >
                  {label}
                </a>
              ))}
            </div>
          </section>
        </div>
      ) : (
        <div className="rounded-card border border-border bg-surface p-5">
          <h2 className="text-lg font-bold">Couldn&rsquo;t load Reports</h2>
          <p className="mt-1 text-sm text-muted">{loadError}</p>
        </div>
      )}
    </div>
  );
}
