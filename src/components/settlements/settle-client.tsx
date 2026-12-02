"use client";

/**
 * Settle Up screen (Phase 6, PRD §5.6; Stitch "Settle up – Flat 4B").
 *
 * Net position hero, suggested transfers labelled "Suggestion, not a
 * payment" (never a payment until recorded), the record form, and the
 * recorded-settlements list. "Pay with UPI" is a plain external link
 * built from the payee's UPI ID — opening it never records anything;
 * only "Mark as paid" submits the form. An amount above the
 * suggestion shows the Stitch overpayment variant: an amber panel
 * with the resulting positions and an explicit confirm step.
 */
import { useActionState, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Handshake } from "lucide-react";
import { Avatar } from "@/components/shared/avatar";
import { formatPaiseAsInr, parseInrToPaise } from "@/lib/money";
import { todayISODate } from "@/lib/validation";
import { buildUpiLink, resultingPositions } from "@/domains/settlements";
import { cn } from "@/lib/utils";
import {
  createSettlementAction,
  deleteSettlementAction,
  restoreSettlementAction,
  type SettlementActionResult,
} from "@/server/actions/settlements";
import type { BalanceRow, HouseholdData, SettlementRow, SuggestionRow } from "@/server/data";

function positionWords(name: string, netPaise: number): string {
  if (netPaise > 0) return `${name} will be owed ${formatPaiseAsInr(netPaise)}`;
  if (netPaise < 0) return `${name} will owe ${formatPaiseAsInr(-netPaise)}`;
  return `${name} will be settled`;
}

export function SettleClient({
  household,
  balances,
  suggestions,
  settlements,
  myUpiId,
}: {
  household: HouseholdData;
  balances: BalanceRow[];
  suggestions: SuggestionRow[];
  settlements: SettlementRow[];
  myUpiId: string | null;
}) {
  const router = useRouter();
  const balanceByMember = useMemo(
    () => new Map(balances.map((b) => [b.memberId, b.netPositionPaise])),
    [balances],
  );
  const myNet = balanceByMember.get(household.myMemberId) ?? 0;
  const memberName = (id: string) =>
    household.members.find((m) => m.id === id)?.displayName ?? "Member";
  const memberUpi = (id: string) =>
    household.members.find((m) => m.id === id)?.upiId ?? null;

  const [state, action, pending] = useActionState<SettlementActionResult | null, FormData>(
    createSettlementAction,
    null,
  );
  const [payerId, setPayerId] = useState("");
  const [payeeId, setPayeeId] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [confirmArmed, setConfirmArmed] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // The suggestion for the currently selected payer → payee pair.
  const pairSuggestion = suggestions.find(
    (s) => s.fromMemberId === payerId && s.toMemberId === payeeId,
  );
  const amountPaise = useMemo(() => {
    try {
      return amount.trim() === "" ? 0 : parseInrToPaise(amount);
    } catch {
      return 0;
    }
  }, [amount]);
  const isOverpayment =
    pairSuggestion !== undefined && amountPaise > pairSuggestion.amountPaise;
  const overBy = isOverpayment ? amountPaise - (pairSuggestion?.amountPaise ?? 0) : 0;
  const resulting = useMemo(() => {
    if (!payerId || !payeeId || amountPaise <= 0) return null;
    return resultingPositions(balanceByMember, payerId, payeeId, amountPaise);
  }, [balanceByMember, payerId, payeeId, amountPaise]);

  const upiLink =
    payeeId && amountPaise > 0
      ? buildUpiLink(memberUpi(payeeId), memberName(payeeId), amountPaise, note || undefined)
      : null;

  function prefill(s: SuggestionRow) {
    setPayerId(s.fromMemberId);
    setPayeeId(s.toMemberId);
    setAmount((s.amountPaise / 100).toFixed(2));
    setConfirmArmed(false);
    setFormError(null);
    document.getElementById("settle-amount")?.focus();
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    if (isOverpayment && !confirmArmed) {
      e.preventDefault();
      setConfirmArmed(true);
      return;
    }
    setConfirmArmed(false);
  }

  // After a successful record the server revalidates /settle, so the
  // balances and recorded list refresh; the form is cleared with the
  // "Record another" button below (no setState-in-effect).
  function resetForm() {
    setPayerId("");
    setPayeeId("");
    setAmount("");
    setNote("");
    setConfirmArmed(false);
    setFormError(null);
    router.refresh();
  }

  const activeSettlements = settlements.filter((s) => !s.deletedAt);
  const deletedSettlements = settlements.filter((s) => s.deletedAt);
  const allSettled = balances.length > 0 && balances.every((b) => b.netPositionPaise === 0);

  return (
    <div className="space-y-6">
      {/* Net balance hero (Stitch). */}
      <section className="rounded-card border border-border bg-surface p-5">
        <p className="text-xs font-semibold tracking-wide text-muted uppercase">
          Your net balance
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
              : "You are all settled overall"}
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
                      Moved out
                    </span>
                  )}
                </span>
                <span className={cn("font-semibold tabular-nums", net > 0 ? "text-owed" : net < 0 ? "text-owe" : "text-muted")}>
                  {net > 0
                    ? `↑ is owed ${formatPaiseAsInr(net)}`
                    : net < 0
                      ? `↓ owes ${formatPaiseAsInr(-net)}`
                      : "₹0.00"}
                </span>
              </li>
            );
          })}
        </ul>
        {allSettled && (
          <p className="mt-4 rounded-xl bg-surface-muted px-4 py-3 text-sm font-semibold text-owed">
            ✓ Ledger balanced — no outstanding balances or pending transfers.
          </p>
        )}
      </section>

      {/* Suggested transfers — clearly not payments. */}
      {suggestions.length > 0 && (
        <section className="rounded-card border border-border bg-surface p-5">
          <h2 className="font-bold">Suggested transfers</h2>
          <p className="text-xs text-muted">Calculated to settle debts in the fewest payments.</p>
          <ul className="mt-3 space-y-3">
            {suggestions.map((s, i) => (
              <li key={i} className="flex items-center justify-between gap-2 text-sm">
                <span>
                  <strong>{memberName(s.fromMemberId)}</strong> pays{" "}
                  <strong>{memberName(s.toMemberId)}</strong>
                  <span className="block text-xs text-muted">Via UPI or cash · Clears balance</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="font-semibold tabular-nums">{formatPaiseAsInr(s.amountPaise)}</span>
                  <span className="rounded-full dark:rounded bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary">
                    Suggestion, not a payment
                  </span>
                  <button
                    type="button"
                    onClick={() => prefill(s)}
                    className="min-h-9 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground"
                  >
                    Record this
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Record a settlement. */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="flex items-center gap-2 font-bold">
          <Handshake className="size-5" /> Record settlement
        </h2>
        <p className="text-xs text-muted">
          Marking as paid records the payment in {household.name}. Opening UPI does not record it.
        </p>
        {state && !state.ok && (
          <p role="alert" className="mt-3 rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
            {state.error}
          </p>
        )}
        {state?.ok && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-surface-muted px-4 py-3 text-sm">
            <p role="status">Settlement recorded.</p>
            <button
              type="button"
              onClick={resetForm}
              className="min-h-9 shrink-0 rounded-lg border border-border px-3 text-xs font-semibold"
            >
              Record another
            </button>
          </div>
        )}
        {formError && (
          <p role="alert" className="mt-3 rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
            {formError}
          </p>
        )}
        <form action={action} onSubmit={handleSubmit} className="mt-4 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="settle-payer" className="text-xs font-semibold tracking-wide text-muted uppercase">
                Payer
              </label>
              <select
                id="settle-payer"
                name="payerMemberId"
                value={payerId}
                onChange={(e) => {
                  setPayerId(e.target.value);
                  setConfirmArmed(false);
                }}
                required
                className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-3 text-base outline-none focus:border-primary"
              >
                <option value="">Who paid?</option>
                {household.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                    {m.id === household.myMemberId ? " (you)" : ""}
                    {m.status === "inactive" ? " (moved out)" : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="settle-payee" className="text-xs font-semibold tracking-wide text-muted uppercase">
                Payee
              </label>
              <select
                id="settle-payee"
                name="payeeMemberId"
                value={payeeId}
                onChange={(e) => {
                  setPayeeId(e.target.value);
                  setConfirmArmed(false);
                }}
                required
                className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-3 text-base outline-none focus:border-primary"
              >
                <option value="">Who received?</option>
                {household.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                    {m.id === household.myMemberId ? " (you)" : ""}
                    {m.status === "inactive" ? " (moved out)" : ""}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="settle-amount" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Amount received / paid
            </label>
            <input
              id="settle-amount"
              name="amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setConfirmArmed(false);
              }}
              placeholder="0.00"
              required
              className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base tabular-nums outline-none focus:border-primary"
            />
            {pairSuggestion && (
              <p className="mt-1 text-xs text-muted">
                ✓ Suggested transfer amount is {formatPaiseAsInr(pairSuggestion.amountPaise)}
              </p>
            )}
            {state && !state.ok && state.fieldErrors?.amount && (
              <p className="mt-1 text-sm text-owe">{state.fieldErrors.amount}</p>
            )}
          </div>

          <div>
            <label htmlFor="settle-date" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Date
            </label>
            <input
              id="settle-date"
              name="settlementDate"
              type="date"
              defaultValue={todayISODate()}
              max={todayISODate()}
              required
              className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
            />
          </div>

          <div>
            <label htmlFor="settle-note" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Note <span className="font-normal normal-case">(optional)</span>
            </label>
            <input
              id="settle-note"
              name="note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={200}
              placeholder="UPI transfer for groceries & electricity"
              className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
            />
          </div>

          {/* Overpayment variant (Stitch): amber warning + explicit confirm. */}
          {isOverpayment && resulting && (
            <div className="rounded-xl border border-warning/40 bg-warning-bg p-4 text-sm">
              <p className="font-semibold text-warning">
                This is {formatPaiseAsInr(overBy)} more than suggested.
              </p>
              <p className="mt-1">
                Suggested amount was {formatPaiseAsInr(pairSuggestion?.amountPaise ?? 0)}.
              </p>
              <p className="mt-1">
                After this, {positionWords(memberName(payerId), resulting.get(payerId) ?? 0)} and{" "}
                {positionWords(memberName(payeeId), resulting.get(payeeId) ?? 0)}.
              </p>
              {confirmArmed ? (
                <p className="mt-2 font-semibold">
                  Tap “Confirm &amp; record {formatPaiseAsInr(amountPaise)}” below to record the overpayment.
                </p>
              ) : (
                <p className="mt-2 text-xs text-muted">
                  Tap “Mark as paid” once to review, then again to confirm.
                </p>
              )}
            </div>
          )}

          <div className="flex gap-2">
            {upiLink ? (
              <a
                href={upiLink}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-11 flex-1 items-center justify-center rounded-lg border border-border px-4 text-sm font-semibold"
              >
                Pay with UPI
              </a>
            ) : (
              <span className="flex min-h-11 flex-1 items-center justify-center rounded-lg border border-border px-4 text-center text-xs text-muted">
                {payeeId
                  ? `${memberName(payeeId)} has no UPI ID set — add one in More → Profile.`
                  : "Pick a payee to see the UPI link."}
              </span>
            )}
            <button
              type="submit"
              disabled={pending || !payerId || !payeeId || amount.trim() === ""}
              onClick={() => {
                if (!payerId || payerId === payeeId) {
                  setFormError("Payer and payee must be different members.");
                }
              }}
              className="min-h-11 flex-1 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              {pending
                ? "Recording…"
                : isOverpayment && confirmArmed
                  ? `Confirm & record ${formatPaiseAsInr(amountPaise)}`
                  : "Mark as paid"}
            </button>
          </div>
          {isOverpayment && confirmArmed && (
            <button
              type="button"
              onClick={() => {
                setConfirmArmed(false);
                setAmount(pairSuggestion ? (pairSuggestion.amountPaise / 100).toFixed(2) : amount);
              }}
              className="min-h-11 w-full rounded-lg border border-border px-5 text-sm font-semibold"
            >
              Cancel (keep {formatPaiseAsInr(pairSuggestion?.amountPaise ?? 0)})
            </button>
          )}
          {myUpiId === null && (
            <p className="text-xs text-muted">
              Tip: add your own UPI ID in More → Profile so flatmates can pay you with one tap.
            </p>
          )}
        </form>
      </section>

      {/* Recorded settlements. */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="font-bold">Recorded settlements — {activeSettlements.length}</h2>
        {activeSettlements.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            No settlements recorded yet. Settlements adjust balances between flatmates without creating new shared expenses.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {activeSettlements.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 text-sm">
                <span>
                  <strong>{memberName(s.payerMemberId)}</strong> paid{" "}
                  <strong>{memberName(s.payeeMemberId)}</strong>
                  <span className="block text-xs text-muted">
                    {new Date(`${s.settlementDate}T12:00:00`).toLocaleDateString("en-IN", {
                      day: "numeric",
                      month: "short",
                      timeZone: "Asia/Kolkata",
                    })}
                    {s.note ? ` · ${s.note}` : ""}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="font-semibold tabular-nums">{formatPaiseAsInr(s.amountPaise)}</span>
                  <button
                    type="button"
                    disabled={busyId === s.id}
                    onClick={async () => {
                      setBusyId(s.id);
                      const res = await deleteSettlementAction(s.id, s.version);
                      setBusyId(null);
                      if (!res.ok) setFormError(res.error);
                      else router.refresh();
                    }}
                    className="min-h-9 rounded-lg border border-border px-3 text-xs font-semibold text-owe disabled:opacity-50"
                  >
                    Delete
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {deletedSettlements.length > 0 && (
          <div className="mt-4 border-t border-border pt-3">
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">
              Deleted — restorable
            </p>
            <ul className="mt-2 space-y-2">
              {deletedSettlements.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 text-sm text-muted">
                  <span>
                    {memberName(s.payerMemberId)} → {memberName(s.payeeMemberId)} ·{" "}
                    {formatPaiseAsInr(s.amountPaise)}
                  </span>
                  <button
                    type="button"
                    disabled={busyId === s.id}
                    onClick={async () => {
                      setBusyId(s.id);
                      const res = await restoreSettlementAction(s.id);
                      setBusyId(null);
                      if (!res.ok) setFormError(res.error);
                      else router.refresh();
                    }}
                    className="min-h-9 rounded-lg border border-border px-3 text-xs font-semibold disabled:opacity-50"
                  >
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}
