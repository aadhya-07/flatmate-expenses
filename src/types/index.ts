/**
 * Shared financial types. Pure data — no React, Next.js or Supabase
 * imports anywhere in this module or its dependents.
 */

/** Money is integer paise. Never use floating-point arithmetic for money. */
export type Paise = number;

export type SplitMethod =
  | "equal_all"
  | "equal_selected"
  | "custom_amounts"
  | "percentages";

export interface ParticipantInput {
  memberId: string;
  /** Determines remainder allocation order. Unique per expense. */
  allocationOrder: number;
  /**
   * Method-specific input: paise for `custom_amounts`, integer basis
   * points (10,000 = 100%) for `percentages`. Ignored for equal splits.
   */
  inputValue?: number;
}

export interface AllocatedShare {
  memberId: string;
  sharePaise: Paise;
  allocationOrder: number;
}

export interface ExpenseShareInput {
  memberId: string;
  sharePaise: Paise;
}

export interface ExpenseWithShares {
  paidByMemberId: string;
  amountPaise: Paise;
  shares: ExpenseShareInput[];
  /** Soft-deleted records are excluded from balances. */
  isDeleted?: boolean;
}

export interface SettlementInput {
  payerMemberId: string;
  payeeMemberId: string;
  amountPaise: Paise;
  /** Soft-deleted records are excluded from balances. */
  isDeleted?: boolean;
}

export interface SuggestedTransfer {
  /** Debtor — the member who should pay. */
  fromMemberId: string;
  /** Creditor — the member who should receive. */
  toMemberId: string;
  amountPaise: Paise;
}
