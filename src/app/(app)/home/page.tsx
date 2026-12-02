import Link from "next/link";
import { Calendar, ChevronLeft, ChevronRight, Handshake } from "lucide-react";
import { Avatar } from "@/components/shared/avatar";
import { addMonthsIST, monthEndIST, monthStartIST, todayIST } from "@/lib/dates";
import { formatPaiseAsInr } from "@/lib/money";
import { cn } from "@/lib/utils";
import { getSessionUser } from "@/server/auth/session";
import {
  getAudit,
  getBalances,
  getBudgets,
  getDraftInstances,
  getHouseholdData,
  ensureDrafts,
  listExpenses,
  type AuditRow,
  type BalanceRow,
  type BudgetRow,
  type DraftInstanceRow,
  type ExpenseRow,
  type HouseholdData,
  type SuggestionRow,
} from "@/server/data";

function relativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" });
}

function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

interface HomeData {
  balances: BalanceRow[];
  suggestions: SuggestionRow[];
  monthExpenses: ExpenseRow[];
  allExpensesCount: number;
  activity: AuditRow[];
  drafts: DraftInstanceRow[];
  budgets: BudgetRow[];
}

/**
 * Pure presentational dashboard — no data fetching, so the Page
 * below can catch fetch errors with try/catch without putting JSX
 * inside the try block (React error-boundary lint rule).
 */
function HomeDashboard({
  household,
  data,
  isCurrentMonth,
}: {
  household: HouseholdData;
  data: HomeData;
  isCurrentMonth: boolean;
}) {
  const balanceByMember = new Map(
    data.balances.map((b) => [b.memberId, b.netPositionPaise]),
  );
  const myNet = balanceByMember.get(household.myMemberId) ?? 0;
  const memberName = (id: string) =>
    household.members.find((m) => m.id === id)?.displayName ?? "Member";

  const monthTotal = data.monthExpenses.reduce((s, e) => s + e.amountPaise, 0);
  const paidByMember = new Map<string, number>();
  const shareByMember = new Map<string, number>();
  for (const e of data.monthExpenses) {
    paidByMember.set(e.paidByMemberId, (paidByMember.get(e.paidByMemberId) ?? 0) + e.amountPaise);
    for (const s of e.shares) {
      shareByMember.set(s.memberId, (shareByMember.get(s.memberId) ?? 0) + s.sharePaise);
    }
  }
  const spentByCategory = new Map<string, number>();
  for (const e of data.monthExpenses) {
    spentByCategory.set(e.categoryId, (spentByCategory.get(e.categoryId) ?? 0) + e.amountPaise);
  }

  return (
    <div className="space-y-6">
      {/* Net position */}
      <section className="rounded-card border border-border bg-surface p-5">
        <p className="text-xs font-semibold tracking-wide text-muted uppercase">
          Your net position
        </p>
        <p
          className={cn(
            "mt-1 text-[40px] leading-[48px] font-bold tracking-[-0.02em] tabular-nums",
            myNet > 0 ? "text-owed" : myNet < 0 ? "text-owe" : "text-foreground",
          )}
        >
          {formatPaiseAsInr(Math.abs(myNet))}
        </p>
        <p className="mt-2 text-sm">
          {myNet > 0
            ? `You are owed ${formatPaiseAsInr(myNet)} overall`
            : myNet < 0
              ? `You owe ${formatPaiseAsInr(-myNet)} overall`
              : "You are settled overall"}
        </p>
        <ul className="mt-4 space-y-2">
          {household.members.map((m, i) => {
            const net = balanceByMember.get(m.id) ?? 0;
            return (
              <li key={m.id} className="flex items-center gap-3 text-sm">
                <Avatar name={m.displayName} tone={i} size="sm" />
                <span className="flex-1 font-semibold">
                  {m.displayName}
                  {m.id === household.myMemberId ? " (you)" : ""}
                  {m.status === "inactive" && (
                    <span className="ml-2 rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-muted">
                      Moved out · settled
                    </span>
                  )}
                </span>
                {net !== 0 ? (
                  <span className={cn("font-semibold tabular-nums", net > 0 ? "text-owed" : "text-owe")}>
                    {net > 0 ? "↑ " : "↓ "}
                    {net > 0
                      ? `is owed ${formatPaiseAsInr(net)}`
                      : `owes ${formatPaiseAsInr(-net)}`}
                  </span>
                ) : (
                  <span className="font-semibold text-muted tabular-nums">₹0.00</span>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {/* Suggested transfers */}
      {data.suggestions.length > 0 && (
        <section className="rounded-card border border-border bg-surface p-5">
          <p className="text-xs font-semibold tracking-wide text-muted uppercase">
            Suggested transfers · auto-calculated
          </p>
          <ul className="mt-3 space-y-2">
            {data.suggestions.map((s, i) => (
              <li key={i} className="flex items-center justify-between gap-2 text-sm">
                <span>
                  <strong>{memberName(s.fromMemberId)}</strong> →{" "}
                  <strong>{memberName(s.toMemberId)}</strong>
                </span>
                <span className="flex items-center gap-2">
                  <span className="rounded-full dark:rounded bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary">
                    Suggestion
                  </span>
                  <span className="font-semibold tabular-nums">{formatPaiseAsInr(s.amountPaise)}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted">
            Suggestions are not payments — only a recorded settlement
            changes balances.
          </p>
          <Link
            href="/settle"
            className="mt-3 flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground"
          >
            <Handshake className="size-4" /> Settle up
          </Link>
        </section>
      )}

      {/* Monthly overview */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="text-lg font-bold">
          Household spent {formatPaiseAsInr(monthTotal)} this month
        </h2>
        <ul className="mt-3 space-y-2 text-sm">
          {household.members
            .filter((m) => (paidByMember.get(m.id) ?? 0) > 0 || (shareByMember.get(m.id) ?? 0) > 0)
            .map((m) => (
              <li key={m.id} className="flex items-center gap-3">
                <Avatar
                  name={m.displayName}
                  tone={household.members.findIndex((x) => x.id === m.id)}
                  size="sm"
                />
                <span className="flex-1 font-semibold">
                  {m.displayName}
                  {m.id === household.myMemberId ? " (you)" : ""}
                </span>
                <span className="tabular-nums">
                  Paid {formatPaiseAsInr(paidByMember.get(m.id) ?? 0)} · Share{" "}
                  {formatPaiseAsInr(shareByMember.get(m.id) ?? 0)}
                </span>
              </li>
            ))}
          {data.monthExpenses.length === 0 && (
            <li className="text-muted">No expenses in this month yet.</li>
          )}
        </ul>
      </section>

      {/* Draft bills — only when drafts exist (Phase 8 owns the flow). */}
      {isCurrentMonth && data.drafts.length > 0 && (
        <section className="rounded-card border border-border bg-surface p-5">
          <h2 className="text-lg font-bold">Draft bills checklist</h2>
          <p className="text-sm text-muted">Recurring monthly dues · current month</p>
          <ul className="mt-3 space-y-3">
            {data.drafts.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 text-sm">
                <span>
                  <span className="font-semibold">{d.templateName}</span>
                  <span className="block text-muted">
                    Due {new Date(d.dueDate).getDate()}
                    {d.status === "draft" ? " · Draft" : d.status === "confirmed" ? " · Confirmed" : " · Skipped"}
                  </span>
                </span>
                <span className="font-semibold tabular-nums">{formatPaiseAsInr(d.amountPaise)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted">
            Confirm, edit or skip drafts on the Bills tab.
          </p>
        </section>
      )}

      {/* Budgets — only when caps exist. */}
      {data.budgets.length > 0 && (
        <section className="rounded-card border border-border bg-surface p-5">
          <h2 className="text-lg font-bold">Monthly budgets</h2>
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
                      {formatPaiseAsInr(spent)} of {formatPaiseAsInr(b.capPaise)} · {pct}%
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
        </section>
      )}

      {/* Recent activity */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="text-lg font-bold">Recent activity</h2>
        {data.activity.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            No expenses yet — add your first one with the + button.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {data.activity.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-3 text-sm">
                <span>
                  <strong>{a.actorName}</strong> {a.action} a {a.entityType.replaceAll("_", " ")}
                </span>
                <span className="shrink-0 text-muted">{relativeTime(a.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.allExpensesCount === 0 && (
        <p className="rounded-card border border-dashed border-border p-5 text-center text-sm text-muted">
          No expenses yet, add your first one — tap + below.
        </p>
      )}
    </div>
  );
}

// Reads the session + household data at request time: cannot be
// prerendered into the static shell under Cache Components
// (see Next.js auth guide).
export const instant = false;

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  const params = await searchParams;
  const user = await getSessionUser();
  if (!user) return null; // (app) layout already redirects.
  const household = await getHouseholdData(user.id);
  if (!household) return null;

  const currentMonth = todayIST().slice(0, 7);
  let month = params.month ?? currentMonth;
  if (!/^\d{4}-\d{2}$/.test(month) || month > currentMonth) month = currentMonth;
  const monthStart = monthStartIST(`${month}-01`);
  const monthEnd = monthEndIST(`${month}-01`);
  const prevMonth = addMonthsIST(`${month}-01`, -1).slice(0, 7);
  const nextMonth = addMonthsIST(`${month}-01`, 1).slice(0, 7);
  const isCurrentMonth = month === currentMonth;

  let data: HomeData | null = null;
  let loadError: string | null = null;
  try {
    const [, balancesData, monthExpenses, allExpenses, activity, drafts, budgets] =
      await Promise.all([
        // On-demand idempotent draft generation (DECISIONS.md): opening
        // Home at month start creates this month's drafts exactly once.
        isCurrentMonth
          ? ensureDrafts(user.id, household.householdId, monthStart)
          : Promise.resolve(0),
        getBalances(household.householdId),
        listExpenses(household.householdId, { month }),
        listExpenses(household.householdId, {}),
        getAudit(household.householdId, { limit: 10 }),
        getDraftInstances(household.householdId, monthStart),
        getBudgets(household.householdId, monthStart),
      ]);
    data = {
      balances: balancesData.balances,
      suggestions: balancesData.suggestions,
      monthExpenses,
      allExpensesCount: allExpenses.length,
      activity,
      drafts,
      budgets,
    };
  } catch (e) {
    loadError = e instanceof Error ? e.message : "Something went wrong.";
  }

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-bold">{household.name}</h1>
        <p className="text-sm text-muted">Home</p>
      </header>
      {/* Month selector — Stitch: bordered card row with calendar icon. */}
      <div className="flex items-center justify-between rounded-lg border border-border bg-surface px-2 py-1.5">
        <Link
          href={`/home?month=${prevMonth}`}
          aria-label="Previous month"
          className="flex size-9 items-center justify-center rounded-lg hover:bg-surface-muted"
        >
          <ChevronLeft className="size-5" />
        </Link>
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Calendar className="size-4 text-muted" />
          {monthLabel(month)}
        </span>
        {isCurrentMonth ? (
          <span className="flex size-9 items-center justify-center rounded-lg text-muted/40" aria-hidden>
            <ChevronRight className="size-5" />
          </span>
        ) : (
          <Link
            href={`/home?month=${nextMonth}`}
            aria-label="Next month"
            className="flex size-9 items-center justify-center rounded-lg hover:bg-surface-muted"
          >
            <ChevronRight className="size-5" />
          </Link>
        )}
      </div>
      <p className="text-xs text-muted">
        {monthStart} – {monthEnd} · Balances are cumulative across all months.
      </p>
      {data ? (
        <HomeDashboard household={household} data={data} isCurrentMonth={isCurrentMonth} />
      ) : (
        <div className="rounded-card border border-border bg-surface p-5">
          <h2 className="text-lg font-bold">Couldn&rsquo;t load Home</h2>
          <p className="mt-1 text-sm text-muted">{loadError}</p>
          <Link
            href="/home"
            className="mt-3 inline-flex min-h-11 items-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground"
          >
            Retry
          </Link>
        </div>
      )}
    </div>
  );
}
