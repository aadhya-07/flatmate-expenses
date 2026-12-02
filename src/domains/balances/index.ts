/**
 * Member net positions and settlement suggestions (DATA_MODEL §2, §6–§7).
 *
 * Sign convention (DATA_MODEL §2.1, authoritative over PRD §3):
 *   net(m) = paid − shares + settlements_paid − settlements_received
 * Positive means the household owes the member; negative means the
 * member owes the household. Across a household the positions sum to
 * exactly zero. A settlement therefore INCREASES the payer's net
 * position and DECREASES the payee's.
 */
import type {
  ExpenseWithShares,
  Paise,
  SettlementInput,
  SuggestedTransfer,
} from "@/types";

function assertPaise(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer number of paise.`);
  }
}

/**
 * Net position per member from active (non-deleted) expenses and
 * settlements. Every member mentioned anywhere — payer, participant,
 * settlement party — appears in the result, including inactive members
 * with historical records.
 */
export function calculateMemberNetPositions(
  expenses: ExpenseWithShares[],
  settlements: SettlementInput[],
): Map<string, Paise> {
  const positions = new Map<string, Paise>();
  const add = (memberId: string, delta: number) => {
    positions.set(memberId, (positions.get(memberId) ?? 0) + delta);
  };

  for (const expense of expenses) {
    if (expense.isDeleted) continue;
    assertPaise(expense.amountPaise, "Expense amount");
    if (typeof expense.paidByMemberId !== "string" || expense.paidByMemberId === "") {
      throw new Error("Expense must have a payer memberId.");
    }
    const shareTotal = expense.shares.reduce((sum, s) => {
      assertPaise(s.sharePaise, "Expense share");
      add(s.memberId, -s.sharePaise);
      return sum + s.sharePaise;
    }, 0);
    if (shareTotal !== expense.amountPaise) {
      throw new Error(
        `Expense shares total ${shareTotal} paise but the expense is ${expense.amountPaise} paise.`,
      );
    }
    add(expense.paidByMemberId, expense.amountPaise);
  }

  for (const settlement of settlements) {
    if (settlement.isDeleted) continue;
    assertPaise(settlement.amountPaise, "Settlement amount");
    if (settlement.amountPaise === 0) {
      throw new Error("Settlement amount must be greater than zero.");
    }
    if (settlement.payerMemberId === settlement.payeeMemberId) {
      throw new Error("Settlement payer and payee must be different members.");
    }
    add(settlement.payerMemberId, settlement.amountPaise);
    add(settlement.payeeMemberId, -settlement.amountPaise);
  }

  return positions;
}

/** Sum of all net positions — must be exactly 0 for a healthy household. */
export function sumNetPositions(positions: Map<string, Paise>): Paise {
  let total = 0;
  for (const value of positions.values()) total += value;
  return total;
}

/**
 * Greedy settlement suggestions (DATA_MODEL §7.1): match the largest
 * debtor with the largest creditor, transfer the smaller of the two
 * amounts, repeat until every position is zero. Deterministic:
 * amount descending, then member ID ascending.
 *
 * Suggestions are NOT payments — recording a settlement is a separate,
 * explicit step and is the only thing that changes balances.
 */
export function suggestSettlements(
  netPositions: Map<string, Paise>,
): SuggestedTransfer[] {
  const debtors = [...netPositions.entries()]
    .filter(([, net]) => net < 0)
    .map(([memberId, net]) => ({ memberId, owed: -net }))
    .sort((a, b) => b.owed - a.owed || a.memberId.localeCompare(b.memberId));
  const creditors = [...netPositions.entries()]
    .filter(([, net]) => net > 0)
    .map(([memberId, net]) => ({ memberId, due: net }))
    .sort((a, b) => b.due - a.due || a.memberId.localeCompare(b.memberId));

  const suggestions: SuggestedTransfer[] = [];
  let d = 0;
  let c = 0;
  while (d < debtors.length && c < creditors.length) {
    const debtor = debtors[d];
    const creditor = creditors[c];
    const amount = Math.min(debtor.owed, creditor.due);
    suggestions.push({
      fromMemberId: debtor.memberId,
      toMemberId: creditor.memberId,
      amountPaise: amount,
    });
    debtor.owed -= amount;
    creditor.due -= amount;
    if (debtor.owed === 0) d += 1;
    if (creditor.due === 0) c += 1;
  }
  return suggestions;
}

/** Apply suggested transfers to a positions map (used by tests). */
export function applyTransfers(
  netPositions: Map<string, Paise>,
  transfers: SuggestedTransfer[],
): Map<string, Paise> {
  const next = new Map(netPositions);
  for (const t of transfers) {
    next.set(t.fromMemberId, (next.get(t.fromMemberId) ?? 0) + t.amountPaise);
    next.set(t.toMemberId, (next.get(t.toMemberId) ?? 0) - t.amountPaise);
  }
  return next;
}
