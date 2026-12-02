"use client";

/**
 * Expenses ledger (PRD §5.4): rows grouped by date, newest first.
 * Row actions: Edit, Duplicate, Delete (6-second undo toast),
 * Restore (when "Include deleted" is on). Tapping a row opens its
 * detail page. The Add/Edit sheet lives in AddExpenseSheet.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Copy, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { AddExpenseSheet } from "@/components/expenses/add-expense-sheet";
import { Avatar } from "@/components/shared/avatar";
import { formatPaiseAsInr } from "@/lib/money";
import { cn } from "@/lib/utils";
import {
  deleteExpenseAction,
  restoreExpenseAction,
} from "@/server/actions/expenses";
import type { ExpenseRow, HouseholdData } from "@/server/data";

const SPLIT_LABELS: Record<string, string> = {
  equal_all: "Equal · everyone",
  equal_selected: "Equal · selected",
  custom_amounts: "Custom",
  percentages: "Percentages",
};

function dateLabel(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });
}

export function ExpensesClient({
  expenses,
  household,
}: {
  expenses: ExpenseRow[];
  household: HouseholdData;
}) {
  const router = useRouter();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<ExpenseRow | null>(null);
  const [duplicating, setDuplicating] = useState(false);
  const [deleted, setDeleted] = useState<{
    id: string;
    description: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimer.current) clearTimeout(undoTimer.current);
    };
  }, []);

  const memberName = (id: string) =>
    household.members.find((m) => m.id === id)?.displayName ?? "Member";
  const myShare = (e: ExpenseRow) =>
    e.shares.find((s) => s.memberId === household.myMemberId)?.sharePaise;

  function openEdit(expense: ExpenseRow) {
    setEditing(expense);
    setDuplicating(false);
    setSheetOpen(true);
  }

  function openDuplicate(expense: ExpenseRow) {
    setEditing(expense);
    setDuplicating(true);
    setSheetOpen(true);
  }

  async function handleDelete(expense: ExpenseRow) {
    const result = await deleteExpenseAction(expense.id, expense.version);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    setDeleted({ id: expense.id, description: expense.description });
    setNotice(null);
    router.refresh();
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setDeleted(null), 6000);
  }

  async function handleUndo() {
    if (!deleted) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    const result = await restoreExpenseAction(deleted.id);
    setDeleted(null);
    if (!result.ok) setNotice(result.error);
    router.refresh();
  }

  async function handleRestore(expense: ExpenseRow) {
    const result = await restoreExpenseAction(expense.id);
    if (!result.ok) setNotice(result.error);
    router.refresh();
  }

  // Group by date, newest first (server already sorts).
  const groups = new Map<string, ExpenseRow[]>();
  for (const e of expenses) {
    const list = groups.get(e.expenseDate) ?? [];
    list.push(e);
    groups.set(e.expenseDate, list);
  }

  return (
    <div className="space-y-4">
      {notice && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {notice}
        </p>
      )}

      {expenses.length === 0 && (
        <div className="rounded-card border border-dashed border-border p-6 text-center">
          <p className="font-semibold">No expenses match these filters</p>
          <p className="mt-1 text-sm text-muted">
            Try clearing a filter — or add your first expense with the + button.
          </p>
          <Link
            href="/expenses"
            className="mt-3 inline-flex min-h-11 items-center rounded-lg border border-border px-5 text-sm font-semibold"
          >
            Clear filters
          </Link>
        </div>
      )}

      {[...groups.entries()].map(([date, rows]) => (
        <section key={date}>
          <h2 className="px-1 pb-2 text-xs font-semibold tracking-wide text-muted uppercase">
            {dateLabel(date)}
          </h2>
          <ul className="space-y-2">
            {rows.map((e) => {
              const share = myShare(e);
              const iPaid = e.paidByMemberId === household.myMemberId;
              return (
                <li
                  key={e.id}
                  className={cn(
                    "rounded-card border border-border bg-surface p-4",
                    e.deletedAt && "opacity-60",
                  )}
                >
                  <div className="flex items-start gap-3">
                    <Avatar
                      name={memberName(e.paidByMemberId)}
                      tone={household.members.findIndex((m) => m.id === e.paidByMemberId)}
                      size="sm"
                    />
                    <Link href={`/expenses/${e.id}`} className="min-w-0 flex-1">
                      <p className={cn("font-semibold", e.deletedAt && "line-through")}>
                        {e.description}
                      </p>
                      <p className="text-xs text-muted">
                        {e.categoryName}
                        {e.merchantName ? ` · ${e.merchantName}` : ""} · Paid by{" "}
                        {iPaid ? "you" : memberName(e.paidByMemberId)}
                      </p>
                      <p className="mt-1 text-xs text-muted">
                        {SPLIT_LABELS[e.splitMethod] ?? e.splitMethod} ·{" "}
                        {e.shares.length} participant{e.shares.length === 1 ? "" : "s"}
                        {e.deletedAt ? " · Deleted" : ""}
                      </p>
                    </Link>
                    <div className="text-right">
                      <p className="font-bold tabular-nums">{formatPaiseAsInr(e.amountPaise)}</p>
                      {share != null && !e.deletedAt && (
                        <p
                          className={cn(
                            "text-xs tabular-nums",
                            share === 0
                              ? "text-muted"
                              : iPaid
                                ? "font-semibold text-owed"
                                : "font-semibold text-owe",
                          )}
                        >
                          {share === 0
                            ? `✓ Settled ${formatPaiseAsInr(0)}`
                            : iPaid && share === e.amountPaise
                              ? "You paid it all"
                              : iPaid
                                ? `↑ You are owed ${formatPaiseAsInr(e.amountPaise - share)}`
                                : `↓ Your share ${formatPaiseAsInr(share)}`}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex gap-2">
                    {e.deletedAt ? (
                      <button
                        type="button"
                        onClick={() => handleRestore(e)}
                        className="flex min-h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold"
                      >
                        <RotateCcw className="size-3.5" /> Restore
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => openEdit(e)}
                          className="flex min-h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold"
                        >
                          <Pencil className="size-3.5" /> Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => openDuplicate(e)}
                          className="flex min-h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold"
                        >
                          <Copy className="size-3.5" /> Duplicate
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(e)}
                          className="flex min-h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold text-owe"
                        >
                          <Trash2 className="size-3.5" /> Delete
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {/* Undo toast — 6 seconds (PRD §5.4). */}
      {deleted && (
        <div className="fixed inset-x-0 bottom-24 z-50 mx-auto flex w-full max-w-[480px] items-center justify-between gap-3 px-4">
          <div className="flex w-full items-center justify-between rounded-card bg-foreground px-4 py-3 text-sm text-background shadow-lg">
            <span>Expense deleted</span>
            <button
              type="button"
              onClick={handleUndo}
              className="min-h-9 rounded-lg bg-primary px-4 font-semibold text-primary-foreground"
            >
              Undo
            </button>
          </div>
        </div>
      )}

      <AddExpenseSheet
        open={sheetOpen}
        onClose={() => {
          setSheetOpen(false);
          setEditing(null);
        }}
        household={household}
        initialExpense={editing}
        duplicate={duplicating}
      />
    </div>
  );
}
