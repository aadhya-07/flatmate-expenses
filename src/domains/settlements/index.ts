/**
 * Settlement helpers (Phase 6, PRD §5.6).
 *
 * The UPI link is a plain external deep link — opening it NEVER
 * records a settlement. Only the explicit "Mark as paid" action,
 * which goes through the Phase 3 create_settlement SQL function,
 * changes balances.
 */
import type { Paise } from "@/types";

/**
 * Build a UPI payment link for a payee. Returns null when the payee
 * has no UPI ID — the UI then hides "Pay with UPI" entirely.
 * Amount is rupees with exactly 2 decimals (PRD §5.6).
 */
export function buildUpiLink(
  payeeUpiId: string | null | undefined,
  payeeName: string,
  amountPaise: Paise,
  note?: string | null,
): string | null {
  if (!payeeUpiId) return null;
  const params = new URLSearchParams({
    pa: payeeUpiId,
    pn: payeeName,
    am: (amountPaise / 100).toFixed(2),
    cu: "INR",
    tn: note?.trim() ? note.trim() : "Flat settle up",
  });
  return `upi://pay?${params.toString()}`;
}

/**
 * Resulting net positions after recording a transfer, from the
 * current positions map (DATA_MODEL §2.1: payer +amount, payee
 * −amount). Used by the overpayment confirmation panel — a preview
 * only; the server recomputes balances on record.
 */
export function resultingPositions(
  current: Map<string, Paise>,
  payerMemberId: string,
  payeeMemberId: string,
  amountPaise: Paise,
): Map<string, Paise> {
  const next = new Map(current);
  next.set(payerMemberId, (next.get(payerMemberId) ?? 0) + amountPaise);
  next.set(payeeMemberId, (next.get(payeeMemberId) ?? 0) - amountPaise);
  return next;
}
