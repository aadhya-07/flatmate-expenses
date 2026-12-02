import { describe, expect, it } from "vitest";
import { allocateShares } from "@/domains/splits";
import {
  applyTransfers,
  calculateMemberNetPositions,
  suggestSettlements,
  sumNetPositions,
} from "@/domains/balances";
import type {
  ExpenseWithShares,
  ParticipantInput,
  SettlementInput,
  SplitMethod,
} from "@/types";

/**
 * Property test (BUILD_PLAN Phase 2): 10,000+ random households.
 * Deterministic seeded PRNG so failures reproduce.
 */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261201);
const randInt = (min: number, max: number) =>
  min + Math.floor(rand() * (max - min + 1));

/** Random partition of `total` into `n` non-negative integer parts (zeros allowed). */
function randomPartition(total: number, n: number): number[] {
  if (n === 1) return [total];
  const cuts: number[] = [];
  for (let k = 0; k < n - 1; k++) cuts.push(randInt(0, total));
  cuts.sort((a, b) => a - b);
  const parts: number[] = [];
  let prev = 0;
  for (const cut of cuts) {
    parts.push(cut - prev);
    prev = cut;
  }
  parts.push(total - prev);
  return parts;
}

const METHODS: SplitMethod[] = [
  "equal_all",
  "equal_selected",
  "custom_amounts",
  "percentages",
];

function randomParticipants(
  memberIds: string[],
  method: SplitMethod,
  amountPaise: number,
): ParticipantInput[] {
  const shuffled = [...memberIds].sort(() => rand() - 0.5);
  const count =
    method === "equal_all"
      ? memberIds.length
      : randInt(1, memberIds.length);
  const chosen = shuffled.slice(0, count);
  if (method === "custom_amounts") {
    const parts = randomPartition(amountPaise, count);
    return chosen.map((memberId, i) => ({
      memberId,
      allocationOrder: i,
      inputValue: parts[i],
    }));
  }
  if (method === "percentages") {
    const parts = randomPartition(10_000, count);
    return chosen.map((memberId, i) => ({
      memberId,
      allocationOrder: i,
      inputValue: parts[i],
    }));
  }
  return chosen.map((memberId, i) => ({ memberId, allocationOrder: i }));
}

describe("property test — 10,000 random households", () => {
  it("shares always sum to the amount, positions always sum to 0, suggestions always settle", () => {
    const CASES = 10_000;
    for (let i = 0; i < CASES; i++) {
      const memberCount = randInt(2, 6);
      const memberIds = Array.from({ length: memberCount }, (_, j) => `m${j}`);
      const expenseCount = randInt(1, 5);
      const expenses: ExpenseWithShares[] = [];
      for (let e = 0; e < expenseCount; e++) {
        const amountPaise = randInt(1, 10_000_000);
        const method = METHODS[randInt(0, METHODS.length - 1)];
        const participants = randomParticipants(memberIds, method, amountPaise);
        const shares = allocateShares(amountPaise, method, participants);
        // (a) shares sum exactly to the amount.
        expect(
          shares.reduce((sum, s) => sum + s.sharePaise, 0),
          `case ${i} expense ${e}: shares must sum to amount`,
        ).toBe(amountPaise);
        // (b) one share per participant, no duplicates, no negatives.
        expect(new Set(shares.map((s) => s.memberId)).size).toBe(shares.length);
        expect(shares.every((s) => s.sharePaise >= 0)).toBe(true);
        const payer = memberIds[randInt(0, memberIds.length - 1)];
        expenses.push({
          paidByMemberId: payer,
          amountPaise,
          shares: shares.map((s) => ({
            memberId: s.memberId,
            sharePaise: s.sharePaise,
          })),
        });
      }

      // Random settlements between members (including oversized ones).
      const settlements: SettlementInput[] = [];
      const settlementCount = randInt(0, 4);
      for (let s = 0; s < settlementCount; s++) {
        const payer = memberIds[randInt(0, memberIds.length - 1)];
        let payee = memberIds[randInt(0, memberIds.length - 1)];
        if (payee === payer) payee = memberIds[(memberIds.indexOf(payer) + 1) % memberIds.length];
        settlements.push({
          payerMemberId: payer,
          payeeMemberId: payee,
          amountPaise: randInt(1, 5_000_000),
        });
      }

      const positions = calculateMemberNetPositions(expenses, settlements);
      // (c) net positions sum to exactly 0.
      expect(sumNetPositions(positions), `case ${i}: positions must sum to 0`).toBe(0);

      const suggestions = suggestSettlements(positions);
      // (d) suggestions zero out every position.
      const settled = applyTransfers(positions, suggestions);
      for (const [memberId, net] of settled) {
        expect(net, `case ${i}: ${memberId} must be settled`).toBe(0);
      }
      // (e) total suggested transfers equal total owed.
      const totalOwed = [...positions.values()]
        .filter((v) => v < 0)
        .reduce((sum, v) => sum - v, 0);
      expect(
        suggestions.reduce((sum, s) => sum + s.amountPaise, 0),
        `case ${i}: suggested total must equal total owed`,
      ).toBe(totalOwed);
    }
  }, 60_000);
});
