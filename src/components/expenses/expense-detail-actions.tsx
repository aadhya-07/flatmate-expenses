"use client";

/** Expense detail actions: Edit (sheet), Delete / Restore, and the
 * audit history is rendered by the server page below the card. */
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Pencil, RotateCcw, Trash2 } from "lucide-react";
import { AddExpenseSheet } from "@/components/expenses/add-expense-sheet";
import {
  deleteExpenseAction,
  restoreExpenseAction,
} from "@/server/actions/expenses";
import type { ExpenseRow, HouseholdData } from "@/server/data";

export function ExpenseDetailActions({
  expense,
  household,
}: {
  expense: ExpenseRow;
  household: HouseholdData;
}) {
  const router = useRouter();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete() {
    const result = await deleteExpenseAction(expense.id, expense.version);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    router.push("/expenses");
    router.refresh();
  }

  async function handleRestore() {
    const result = await restoreExpenseAction(expense.id);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    router.refresh();
  }

  return (
    <div className="space-y-3">
      {error && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {expense.deletedAt ? (
          <button
            type="button"
            onClick={handleRestore}
            className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-surface px-5 text-sm font-semibold"
          >
            <RotateCcw className="size-4" /> Restore expense
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-surface px-5 text-sm font-semibold"
            >
              <Pencil className="size-4" /> Edit expense
            </button>
            <button
              type="button"
              onClick={handleDelete}
              className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-5 text-sm font-semibold text-owe"
            >
              <Trash2 className="size-4" /> Delete
            </button>
          </>
        )}
      </div>
      <AddExpenseSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        household={household}
        initialExpense={expense}
      />
    </div>
  );
}
