import { describe, expect, it } from "vitest";
import {
  applyTransfers,
  calculateMemberNetPositions,
  suggestSettlements,
  sumNetPositions,
} from "@/domains/balances";
import type { ExpenseWithShares, SettlementInput } from "@/types";
import fixtures from "../fixtures/financial-cases.json";

const expense = (
  paidByMemberId: string,
  amountPaise: number,
  shares: [string, number][],
  isDeleted = false,
): ExpenseWithShares => ({
  paidByMemberId,
  amountPaise,
  shares: shares.map(([memberId, sharePaise]) => ({ memberId, sharePaise })),
  isDeleted,
});

const settlement = (
  payerMemberId: string,
  payeeMemberId: string,
  amountPaise: number,
  isDeleted = false,
): SettlementInput => ({ payerMemberId, payeeMemberId, amountPaise, isDeleted });

const asMap = (obj: Record<string, number>) => new Map(Object.entries(obj));

describe("calculateMemberNetPositions — shared fixtures", () => {
  for (const c of fixtures.balanceCases) {
    it(c.id, () => {
      const positions = calculateMemberNetPositions(
        c.expenses as ExpenseWithShares[],
        c.settlements as SettlementInput[],
      );
      expect(Object.fromEntries(positions)).toEqual(c.expectedNetPaise);
      expect(sumNetPositions(positions)).toBe(0);
    });
  }
});

describe("calculateMemberNetPositions", () => {
  it("single expense: payer is owed, participants owe (DATA_MODEL §2.2)", () => {
    const positions = calculateMemberNetPositions(
      [expense("aarav", 90_000, [["aarav", 30_000], ["meera", 30_000], ["rohan", 30_000]])],
      [],
    );
    expect(Object.fromEntries(positions)).toEqual({
      aarav: 60_000,
      meera: -30_000,
      rohan: -30_000,
    });
  });

  it("payer excluded from participants is credited in full, with no share", () => {
    const positions = calculateMemberNetPositions(
      [expense("aarav", 90_000, [["meera", 45_000], ["rohan", 45_000]])],
      [],
    );
    expect(Object.fromEntries(positions)).toEqual({
      aarav: 90_000,
      meera: -45_000,
      rohan: -45_000,
    });
  });

  it("multiple payers accumulate", () => {
    const positions = calculateMemberNetPositions(
      [
        expense("aarav", 90_000, [["aarav", 30_000], ["meera", 30_000], ["rohan", 30_000]]),
        expense("meera", 60_000, [["aarav", 20_000], ["meera", 20_000], ["rohan", 20_000]]),
      ],
      [],
    );
    expect(Object.fromEntries(positions)).toEqual({
      aarav: 40_000,
      meera: 10_000,
      rohan: -50_000,
    });
    expect(sumNetPositions(positions)).toBe(0);
  });

  it("partial settlement moves the payer up and the payee down", () => {
    const positions = calculateMemberNetPositions(
      [expense("aarav", 90_000, [["aarav", 30_000], ["meera", 30_000], ["rohan", 30_000]])],
      [settlement("meera", "aarav", 10_000)],
    );
    expect(positions.get("meera")).toBe(-20_000);
    expect(positions.get("aarav")).toBe(50_000);
  });

  it("multiple settlements between one pair accumulate", () => {
    const positions = calculateMemberNetPositions(
      [expense("aarav", 90_000, [["aarav", 30_000], ["meera", 30_000], ["rohan", 30_000]])],
      [
        settlement("meera", "aarav", 10_000),
        settlement("meera", "aarav", 15_000),
      ],
    );
    expect(positions.get("meera")).toBe(-5000);
    expect(positions.get("aarav")).toBe(35_000);
  });

  it("oversized settlement flips the direction (allowed, per PRD E6)", () => {
    const positions = calculateMemberNetPositions(
      [expense("aarav", 90_000, [["aarav", 30_000], ["meera", 30_000], ["rohan", 30_000]])],
      [settlement("meera", "aarav", 40_000)],
    );
    // Meera owed 30,000; paying 40,000 leaves her owed 10,000.
    expect(positions.get("meera")).toBe(10_000);
    expect(positions.get("aarav")).toBe(20_000);
  });

  it("inactive historical members stay in balances", () => {
    const positions = calculateMemberNetPositions(
      [expense("aarav", 90_000, [["aarav", 30_000], ["meera", 30_000], ["kabir", 30_000]])],
      [],
    );
    expect(positions.get("kabir")).toBe(-30_000);
    expect(sumNetPositions(positions)).toBe(0);
  });

  it("soft-deleted expenses and settlements are excluded", () => {
    const positions = calculateMemberNetPositions(
      [
        expense("aarav", 90_000, [["aarav", 30_000], ["meera", 30_000], ["rohan", 30_000]]),
        expense("meera", 60_000, [["aarav", 20_000], ["meera", 20_000], ["rohan", 20_000]], true),
      ],
      [settlement("meera", "aarav", 5000, true)],
    );
    expect(Object.fromEntries(positions)).toEqual({
      aarav: 60_000,
      meera: -30_000,
      rohan: -30_000,
    });
  });

  it("rejects expenses whose shares do not sum to the amount", () => {
    expect(() =>
      calculateMemberNetPositions(
        [expense("aarav", 10_000, [["aarav", 9999]])],
        [],
      ),
    ).toThrow(/shares total/);
  });

  it("rejects same-member settlements and zero settlements", () => {
    expect(() =>
      calculateMemberNetPositions([], [settlement("aarav", "aarav", 1000)]),
    ).toThrow(/different members/);
    expect(() =>
      calculateMemberNetPositions([], [settlement("aarav", "meera", 0)]),
    ).toThrow(/greater than zero/);
  });
});

describe("suggestSettlements", () => {
  it("suggests the fewest transfers to zero every position", () => {
    const suggestions = suggestSettlements(
      asMap({ aarav: 60_000, meera: -30_000, rohan: -30_000 }),
    );
    expect(suggestions).toEqual([
      { fromMemberId: "meera", toMemberId: "aarav", amountPaise: 30_000 },
      { fromMemberId: "rohan", toMemberId: "aarav", amountPaise: 30_000 },
    ]);
    const settled = applyTransfers(
      asMap({ aarav: 60_000, meera: -30_000, rohan: -30_000 }),
      suggestions,
    );
    expect([...settled.values()].every((v) => v === 0)).toBe(true);
  });

  it("matches largest debtor with largest creditor first", () => {
    const suggestions = suggestSettlements(
      asMap({ a: -5000, b: -1000, c: 4000, d: 2000 }),
    );
    expect(suggestions).toEqual([
      { fromMemberId: "a", toMemberId: "c", amountPaise: 4000 },
      { fromMemberId: "a", toMemberId: "d", amountPaise: 1000 },
      { fromMemberId: "b", toMemberId: "d", amountPaise: 1000 },
    ]);
  });

  it("returns nothing when everyone is settled", () => {
    expect(suggestSettlements(asMap({ a: 0, b: 0 }))).toEqual([]);
    expect(suggestSettlements(new Map())).toEqual([]);
  });

  it("suggestions are not payments: they change nothing by themselves", () => {
    const positions = asMap({ aarav: 60_000, meera: -30_000, rohan: -30_000 });
    suggestSettlements(positions);
    expect(Object.fromEntries(positions)).toEqual({
      aarav: 60_000,
      meera: -30_000,
      rohan: -30_000,
    });
  });
});
