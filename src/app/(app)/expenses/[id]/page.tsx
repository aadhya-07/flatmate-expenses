import Link from "next/link";
import { notFound } from "next/navigation";
import { Avatar } from "@/components/shared/avatar";
import { ExpenseDetailActions } from "@/components/expenses/expense-detail-actions";
import { ReceiptsSection } from "@/components/expenses/receipts-client";
import { formatPaiseAsInr } from "@/lib/money";
import { cn } from "@/lib/utils";
import { getSessionUser } from "@/server/auth/session";
import { getExpenseDetail, getHouseholdData, listAttachments } from "@/server/data";

const SPLIT_LABELS: Record<string, string> = {
  equal_all: "Equal · everyone",
  equal_selected: "Equal · selected",
  custom_amounts: "Custom amounts",
  percentages: "Percentages",
};

// Reads the session + household data at request time: cannot be
// prerendered into the static shell under Cache Components
// (see Next.js auth guide).
export const instant = false;

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await getSessionUser();
  if (!user) return null;
  const household = await getHouseholdData(user.id);
  if (!household) return null;
  const detail = await getExpenseDetail(household.householdId, id);
  if (!detail) notFound();
  const { expense, audit } = detail;
  const attachments = await listAttachments(id);

  const memberName = (memberId: string) =>
    household.members.find((m) => m.id === memberId)?.displayName ?? "Member";
  const payer = memberName(expense.paidByMemberId);
  const myShare = expense.shares.find((s) => s.memberId === household.myMemberId);
  const totalSplit = expense.shares.reduce((s, sh) => s + sh.sharePaise, 0);

  return (
    <div className="space-y-4">
      <Link href="/expenses" className="text-sm font-semibold text-primary">
        ← Expenses
      </Link>
      <header className="rounded-card border border-border bg-surface p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">
              {expense.categoryName} · {expense.deletedAt ? "Deleted" : "Unsettled"}
            </p>
            <h1 className="mt-1 text-2xl font-bold">{expense.description}</h1>
            {expense.merchantName && (
              <p className="text-sm text-muted">{expense.merchantName}</p>
            )}
            <p className="mt-1 text-sm text-muted">
              {new Date(`${expense.expenseDate}T12:00:00`).toLocaleDateString("en-IN", {
                day: "numeric",
                month: "short",
                year: "numeric",
                timeZone: "Asia/Kolkata",
              })}{" "}
              · Paid by {payer}
              {expense.paidByMemberId === household.myMemberId ? " (you)" : ""}
            </p>
          </div>
          <p className="text-2xl font-bold tabular-nums">{formatPaiseAsInr(expense.amountPaise)}</p>
        </div>
      </header>

      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="font-bold">
          Split breakdown — {SPLIT_LABELS[expense.splitMethod] ?? expense.splitMethod} (
          {expense.shares.length} {expense.shares.length === 1 ? "person" : "people"})
        </h2>
        <ul className="mt-3 space-y-3">
          {expense.shares.map((s, i) => {
            const isPayer = s.memberId === expense.paidByMemberId;
            const isMe = s.memberId === household.myMemberId;
            return (
              <li key={s.memberId} className="flex items-center gap-3 text-sm">
                <Avatar name={memberName(s.memberId)} tone={i} size="sm" />
                <span className="flex-1">
                  <span className="font-semibold">
                    {memberName(s.memberId)}
                    {isMe ? " (you)" : ""}
                  </span>
                  <span className="block text-xs text-muted">
                    {isPayer
                      ? `Payer · Gets back ${formatPaiseAsInr(expense.amountPaise - s.sharePaise)}`
                      : isMe
                        ? `You owe ${payer}`
                        : `Owes ${payer}`}
                  </span>
                </span>
                <span className="font-semibold tabular-nums">{formatPaiseAsInr(s.sharePaise)}</span>
              </li>
            );
          })}
        </ul>
        <p className="mt-3 border-t border-border pt-3 text-sm">
          Total split {formatPaiseAsInr(totalSplit)} ·{" "}
          {totalSplit === expense.amountPaise ? "Fully split" : "Does not reconcile — data error"}
        </p>
        {myShare && (
          <p className="mt-2 text-sm">
            Your share: <strong className="tabular-nums">{formatPaiseAsInr(myShare.sharePaise)}</strong>
          </p>
        )}
      </section>

      <ExpenseDetailActions expense={expense} household={household} />

      <ReceiptsSection expenseId={expense.id} attachments={attachments} />

      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="font-bold">Activity &amp; audit history</h2>
        {audit.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No audit events recorded yet.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {audit.map((a) => (
              <li key={a.id} className="text-sm">
                <p>
                  <strong>{a.actorName}</strong> {a.action} this expense
                </p>
                <p className="text-xs text-muted">
                  {new Date(a.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                </p>
                {a.beforeData != null && a.afterData != null && (
                  <details className="mt-1 text-xs text-muted">
                    <summary className="cursor-pointer font-semibold">Before / after</summary>
                    <pre className="mt-1 overflow-x-auto rounded-lg bg-surface-muted p-2">
                      {JSON.stringify({ before: a.beforeData, after: a.afterData }, null, 2)}
                    </pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className={cn("mt-3 text-xs text-muted")}>
          Version {expense.version} · Last updated{" "}
          {new Date(expense.updatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
        </p>
      </section>
    </div>
  );
}
