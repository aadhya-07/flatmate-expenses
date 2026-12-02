import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ExpensesClient } from "@/components/expenses/expenses-client";
import { formatPaiseAsInr } from "@/lib/money";
import { getSessionUser } from "@/server/auth/session";
import { getHouseholdData, listExpenses, type ExpenseFilters } from "@/server/data";
import type { SplitMethod } from "@/types";

const PAGE_SIZE = 50;

function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function asArray(v: string | string[] | undefined): string[] {
  if (!v) return [];
  return Array.isArray(v) ? v : [v];
}

// Reads the session + household data at request time: cannot be
// prerendered into the static shell under Cache Components
// (see Next.js auth guide).
export const instant = false;

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const user = await getSessionUser();
  if (!user) return null;
  const household = await getHouseholdData(user.id);
  if (!household) return null;

  const month = typeof params.month === "string" && /^\d{4}-\d{2}$/.test(params.month)
    ? params.month
    : undefined;
  const categoryIds = asArray(params.category);
  const payer = typeof params.payer === "string" ? params.payer : "";
  const participant = typeof params.participant === "string" ? params.participant : "";
  const method = typeof params.method === "string" ? (params.method as SplitMethod) : "";
  const search = typeof params.q === "string" ? params.q : "";
  const includeDeleted = params.deleted === "1";
  const page = Math.max(1, Number(params.page ?? 1) || 1);

  const filters: ExpenseFilters = {
    month,
    categoryIds: categoryIds.length ? categoryIds : undefined,
    payerMemberId: payer || undefined,
    participantMemberId: participant || undefined,
    splitMethod: method || undefined,
    search: search || undefined,
    includeDeleted,
  };

  let expenses: Awaited<ReturnType<typeof listExpenses>> = [];
  let loadError: string | null = null;
  try {
    expenses = await listExpenses(household.householdId, filters);
  } catch (e) {
    loadError = e instanceof Error ? e.message : "Could not load expenses.";
  }

  const totalPages = Math.max(1, Math.ceil(expenses.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageExpenses = expenses.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const monthTotal = expenses.reduce((s, e) => s + e.amountPaise, 0);

  const query = (overrides: Record<string, string | undefined>): string => {
    const sp = new URLSearchParams();
    const base: Record<string, string | undefined> = {
      month,
      payer: payer || undefined,
      participant: participant || undefined,
      method: method || undefined,
      q: search || undefined,
      deleted: includeDeleted ? "1" : undefined,
      ...overrides,
    };
    for (const [k, v] of Object.entries(base)) {
      if (v !== undefined && v !== "") sp.set(k, v);
    }
    for (const c of categoryIds) sp.append("category", c);
    const s = sp.toString();
    return s ? `/expenses?${s}` : "/expenses";
  };

  return (
    <div className="space-y-4">
      <header className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold">Expenses</h1>
          <p className="text-sm text-muted">
            {household.name} · {expenses.length} expense{expenses.length === 1 ? "" : "s"}
            {month ? ` · ${monthLabel(month)}` : " · all time"} ·{" "}
            {formatPaiseAsInr(monthTotal)}
          </p>
        </div>
      </header>

      {/* Filters (PRD §5.4) — GET form, server-applied. */}
      <form method="get" action="/expenses" className="space-y-3 rounded-card border border-border bg-surface p-4">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="f-month" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Month
            </label>
            <input
              id="f-month"
              name="month"
              type="month"
              defaultValue={month ?? ""}
              className="mt-1 min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm outline-none"
            />
          </div>
          <div>
            <label htmlFor="f-q" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Search
            </label>
            <input
              id="f-q"
              name="q"
              defaultValue={search}
              placeholder="Description or merchant"
              className="mt-1 min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm outline-none"
            />
          </div>
          <div>
            <label htmlFor="f-payer" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Payer
            </label>
            <select
              id="f-payer"
              name="payer"
              defaultValue={payer}
              className="mt-1 min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm outline-none"
            >
              <option value="">All</option>
              {household.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                  {m.id === household.myMemberId ? " (me)" : ""}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="f-participant" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Participant
            </label>
            <select
              id="f-participant"
              name="participant"
              defaultValue={participant}
              className="mt-1 min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm outline-none"
            >
              <option value="">All</option>
              {household.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="f-method" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Split method
            </label>
            <select
              id="f-method"
              name="method"
              defaultValue={method}
              className="mt-1 min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm outline-none"
            >
              <option value="">All</option>
              <option value="equal_all">Equal · everyone</option>
              <option value="equal_selected">Equal · selected</option>
              <option value="custom_amounts">Custom</option>
              <option value="percentages">Percentages</option>
            </select>
          </div>
          <div>
            <span className="text-xs font-semibold tracking-wide text-muted uppercase">
              Categories
            </span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {household.categories.map((c) => (
                <label
                  key={c.id}
                  className="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold"
                >
                  <input
                    type="checkbox"
                    name="category"
                    value={c.id}
                    defaultChecked={categoryIds.includes(c.id)}
                    className="accent-[#4b47c9]"
                  />
                  {c.name}
                </label>
              ))}
            </div>
          </div>
        </div>
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            name="deleted"
            value="1"
            defaultChecked={includeDeleted}
            className="size-4 accent-[#4b47c9]"
          />
          Include deleted
        </label>
        <div className="flex gap-2">
          <button
            type="submit"
            className="min-h-11 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground"
          >
            Apply filters
          </button>
          <Link
            href="/expenses"
            className="flex min-h-11 items-center rounded-lg border border-border px-5 text-sm font-semibold"
          >
            Clear filters
          </Link>
        </div>
      </form>

      {loadError ? (
        <div className="rounded-card border border-border bg-surface p-5">
          <p className="font-semibold">Couldn&rsquo;t load expenses</p>
          <p className="text-sm text-muted">{loadError}</p>
          <Link
            href="/expenses"
            className="mt-3 inline-flex min-h-11 items-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground"
          >
            Retry
          </Link>
        </div>
      ) : (
        <>
          <ExpensesClient expenses={pageExpenses} household={household} />
          {totalPages > 1 && (
            <nav className="flex items-center justify-between" aria-label="Pagination">
              {safePage > 1 ? (
                <Link
                  href={query({ page: String(safePage - 1) })}
                  className="flex min-h-11 items-center gap-1 rounded-lg border border-border px-4 text-sm font-semibold"
                >
                  <ChevronLeft className="size-4" /> Previous
                </Link>
              ) : (
                <span />
              )}
              <span className="text-sm text-muted">
                Page {safePage} of {totalPages}
              </span>
              {safePage < totalPages ? (
                <Link
                  href={query({ page: String(safePage + 1) })}
                  className="flex min-h-11 items-center gap-1 rounded-lg border border-border px-4 text-sm font-semibold"
                >
                  Next <ChevronRight className="size-4" />
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
