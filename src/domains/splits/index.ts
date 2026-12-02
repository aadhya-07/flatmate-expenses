/**
 * Split allocation — exact integer-paise allocation (DATA_MODEL §5).
 *
 * The server recomputes shares with this module; the client may only
 * preview. Every allocation sums exactly to the expense amount — no
 * paise is lost or created — and the result is deterministic for a
 * given (amount, method, participants, allocation_order).
 */
import { BASIS_POINTS_TOTAL, MAX_AMOUNT_PAISE, MIN_AMOUNT_PAISE } from "@/lib/money";
import type {
  AllocatedShare,
  Paise,
  ParticipantInput,
  SplitMethod,
} from "@/types";

function validateAmount(amountPaise: Paise): void {
  if (!Number.isSafeInteger(amountPaise)) {
    throw new Error("Expense amount must be a safe integer number of paise.");
  }
  if (amountPaise < MIN_AMOUNT_PAISE || amountPaise > MAX_AMOUNT_PAISE) {
    throw new Error(
      `Expense amount must be between ${MIN_AMOUNT_PAISE} and ${MAX_AMOUNT_PAISE} paise.`,
    );
  }
}

function validateParticipants(participants: ParticipantInput[]): ParticipantInput[] {
  if (!Array.isArray(participants) || participants.length === 0) {
    throw new Error("An expense must have at least one participant.");
  }
  const memberIds = new Set<string>();
  const orders = new Set<number>();
  for (const p of participants) {
    if (typeof p.memberId !== "string" || p.memberId.trim() === "") {
      throw new Error("Each participant must have a non-empty memberId.");
    }
    if (memberIds.has(p.memberId)) {
      throw new Error(`Duplicate participant: ${p.memberId}.`);
    }
    memberIds.add(p.memberId);
    if (!Number.isSafeInteger(p.allocationOrder) || p.allocationOrder < 0) {
      throw new Error(
        `allocationOrder for ${p.memberId} must be a non-negative safe integer.`,
      );
    }
    if (orders.has(p.allocationOrder)) {
      throw new Error(`Duplicate allocationOrder: ${p.allocationOrder}.`);
    }
    orders.add(p.allocationOrder);
  }
  // Deterministic order: allocation_order ascending.
  return [...participants].sort((a, b) => a.allocationOrder - b.allocationOrder);
}

function requireInputValue(p: ParticipantInput, label: string): number {
  const v = p.inputValue;
  if (v === undefined || !Number.isSafeInteger(v) || v < 0) {
    throw new Error(
      `${label} for ${p.memberId} must be a non-negative safe integer.`,
    );
  }
  return v;
}

/**
 * Allocate `amountPaise` among participants.
 *
 * - equal_all / equal_selected: floor(A/N) each; the first `A mod N`
 *   participants by allocation_order get one extra paise.
 * - custom_amounts: inputs are paise and must sum exactly to the amount;
 *   never auto-adjusted.
 * - percentages: inputs are integer basis points summing to 10,000;
 *   largest-remainder method, ties broken by allocation_order.
 */
export function allocateShares(
  amountPaise: Paise,
  method: SplitMethod,
  participants: ParticipantInput[],
): AllocatedShare[] {
  validateAmount(amountPaise);
  const ordered = validateParticipants(participants);
  const n = ordered.length;

  if (method === "equal_all" || method === "equal_selected") {
    const base = Math.floor(amountPaise / n);
    const remainder = amountPaise % n;
    return ordered.map((p, index) => ({
      memberId: p.memberId,
      sharePaise: base + (index < remainder ? 1 : 0),
      allocationOrder: p.allocationOrder,
    }));
  }

  if (method === "custom_amounts") {
    const shares = ordered.map((p) => ({
      memberId: p.memberId,
      sharePaise: requireInputValue(p, "Custom share"),
      allocationOrder: p.allocationOrder,
    }));
    const total = shares.reduce((sum, s) => sum + s.sharePaise, 0);
    if (total !== amountPaise) {
      const diff = amountPaise - total;
      throw new Error(
        `Custom shares total ${total} paise but the expense is ${amountPaise} paise ` +
          `(${diff > 0 ? `${diff} paise unassigned` : `${-diff} paise over`}). ` +
          `Custom shares are never auto-adjusted.`,
      );
    }
    return shares;
  }

  if (method === "percentages") {
    const inputs = ordered.map((p) => ({
      memberId: p.memberId,
      allocationOrder: p.allocationOrder,
      basisPoints: requireInputValue(p, "Percentage (basis points)"),
    }));
    const totalBp = inputs.reduce((sum, i) => sum + i.basisPoints, 0);
    if (totalBp !== BASIS_POINTS_TOTAL) {
      throw new Error(
        `Percentages must total 10,000 basis points (100%), got ${totalBp}.`,
      );
    }
    // numerator = amount * bp is at most 10^8 * 10^4 = 10^12 — safe.
    const floored = inputs.map((i) => {
      const numerator = amountPaise * i.basisPoints;
      return {
        ...i,
        sharePaise: Math.floor(numerator / BASIS_POINTS_TOTAL),
        remainder: numerator % BASIS_POINTS_TOTAL,
      };
    });
    const flooredTotal = floored.reduce((sum, f) => sum + f.sharePaise, 0);
    const leftover = amountPaise - flooredTotal;
    // leftover = sum(remainder) / 10,000 < n, so one paise each to the
    // top `leftover` participants is always enough.
    const ranked = [...floored].sort(
      (a, b) => b.remainder - a.remainder || a.allocationOrder - b.allocationOrder,
    );
    const bonus = new Set(ranked.slice(0, leftover).map((f) => f.memberId));
    return floored.map((f) => ({
      memberId: f.memberId,
      sharePaise: f.sharePaise + (bonus.has(f.memberId) ? 1 : 0),
      allocationOrder: f.allocationOrder,
    }));
  }

  throw new Error(`Unknown split method: ${String(method)}.`);
}
