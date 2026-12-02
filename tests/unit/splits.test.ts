import { describe, expect, it } from "vitest";
import { allocateShares } from "@/domains/splits";
import type { ParticipantInput } from "@/types";
import fixtures from "../fixtures/financial-cases.json";

const p = (
  memberId: string,
  allocationOrder: number,
  inputValue?: number,
): ParticipantInput => ({ memberId, allocationOrder, inputValue });

describe("allocateShares — shared fixtures", () => {
  for (const c of fixtures.allocationCases) {
    it(`${c.id}: ${c.method} ${c.amountPaise} paise`, () => {
      const shares = allocateShares(
        c.amountPaise,
        c.method as never,
        c.participants as ParticipantInput[],
      );
      expect(shares.map((s) => s.sharePaise)).toEqual(c.expectedSharesPaise);
      expect(
        shares.reduce((sum, s) => sum + s.sharePaise, 0),
      ).toBe(c.amountPaise);
    });
  }
});

describe("allocateShares — equal splits", () => {
  it("₹100.00 among 3 gives 3,334 / 3,333 / 3,333", () => {
    const shares = allocateShares(10_000, "equal_all", [
      p("aarav", 0),
      p("meera", 1),
      p("rohan", 2),
    ]);
    expect(shares.map((s) => s.sharePaise)).toEqual([3334, 3333, 3333]);
  });

  it("divides exactly with no remainder", () => {
    const shares = allocateShares(9000, "equal_selected", [
      p("aarav", 0),
      p("meera", 1),
      p("rohan", 2),
    ]);
    expect(shares.map((s) => s.sharePaise)).toEqual([3000, 3000, 3000]);
  });

  it("gives remainder paise to the first participants by allocation_order", () => {
    // allocation_order 2, 0, 1 — the extra paise follow the order, not the input order.
    const shares = allocateShares(10_001, "equal_all", [
      p("rohan", 2),
      p("aarav", 0),
      p("meera", 1),
    ]);
    expect(shares.map((s) => [s.memberId, s.sharePaise])).toEqual([
      ["aarav", 3334],
      ["meera", 3334],
      ["rohan", 3333],
    ]);
  });

  it("handles 2 and many participants", () => {
    expect(
      allocateShares(101, "equal_all", [p("a", 0), p("b", 1)]).map(
        (s) => s.sharePaise,
      ),
    ).toEqual([51, 50]);
    const many = Array.from({ length: 10 }, (_, i) => p(`m${i}`, i));
    const shares = allocateShares(1005, "equal_all", many);
    expect(shares.reduce((s, x) => s + x.sharePaise, 0)).toBe(1005);
    expect(shares.slice(0, 5).map((s) => s.sharePaise)).toEqual([101, 101, 101, 101, 101]);
    expect(shares.slice(5).map((s) => s.sharePaise)).toEqual([100, 100, 100, 100, 100]);
  });
});

describe("allocateShares — percentages", () => {
  it("fractional-paise outcomes use largest remainder", () => {
    // ₹1.00 at 33.33 / 33.33 / 33.34% → 33 / 33 / 34 paise.
    const shares = allocateShares(100, "percentages", [
      p("aarav", 0, 3333),
      p("meera", 1, 3333),
      p("rohan", 2, 3334),
    ]);
    expect(shares.map((s) => s.sharePaise)).toEqual([33, 33, 34]);
  });

  it("rejects basis-point totals that are not 10,000", () => {
    const under = [p("a", 0, 5000), p("b", 1, 4999)];
    const over = [p("a", 0, 5000), p("b", 1, 5001)];
    expect(() => allocateShares(10_000, "percentages", under)).toThrow(/10,000/);
    expect(() => allocateShares(10_000, "percentages", over)).toThrow(/10,000/);
  });

  it("rejects negative percentages", () => {
    expect(() =>
      allocateShares(10_000, "percentages", [p("a", 0, 10_001), p("b", 1, -1)]),
    ).toThrow();
  });
});

describe("allocateShares — custom amounts", () => {
  it("accepts exact custom shares", () => {
    const shares = allocateShares(85_000, "custom_amounts", [
      p("aarav", 0, 30_000),
      p("meera", 1, 30_000),
      p("rohan", 2, 25_000),
    ]);
    expect(shares.map((s) => s.sharePaise)).toEqual([30_000, 30_000, 25_000]);
  });

  it("rejects custom shares one paise under and one paise over", () => {
    const under = [p("a", 0, 5000), p("b", 1, 4999)];
    const over = [p("a", 0, 5000), p("b", 1, 5001)];
    expect(() => allocateShares(10_000, "custom_amounts", under)).toThrow(
      /1 paise unassigned/,
    );
    expect(() => allocateShares(10_000, "custom_amounts", over)).toThrow(
      /1 paise over/,
    );
  });

  it("never auto-adjusts custom shares", () => {
    expect(() =>
      allocateShares(10_000, "custom_amounts", [p("a", 0, 9999), p("b", 1, 0)]),
    ).toThrow();
  });
});

describe("allocateShares — validation", () => {
  it("rejects no participants and duplicate participants", () => {
    expect(() => allocateShares(1000, "equal_all", [])).toThrow(/at least one/);
    expect(() =>
      allocateShares(1000, "equal_all", [p("a", 0), p("a", 1)]),
    ).toThrow(/Duplicate participant/);
    expect(() =>
      allocateShares(1000, "equal_all", [p("a", 0), p("b", 0)]),
    ).toThrow(/Duplicate allocationOrder/);
  });

  it("rejects minimum, maximum and unsafe amounts", () => {
    expect(() => allocateShares(0, "equal_all", [p("a", 0)])).toThrow();
    expect(() => allocateShares(100_000_001, "equal_all", [p("a", 0)])).toThrow();
    expect(() =>
      allocateShares(Number.MAX_SAFE_INTEGER + 1, "equal_all", [p("a", 0)]),
    ).toThrow();
    expect(
      allocateShares(1, "equal_all", [p("a", 0)]).map((s) => s.sharePaise),
    ).toEqual([1]);
    expect(
      allocateShares(100_000_000, "equal_all", [p("a", 0)]).map(
        (s) => s.sharePaise,
      ),
    ).toEqual([100_000_000]);
  });

  it("rejects negative and missing method inputs", () => {
    expect(() =>
      allocateShares(1000, "custom_amounts", [p("a", 0, -5), p("b", 1, 1005)]),
    ).toThrow();
    expect(() =>
      allocateShares(1000, "custom_amounts", [p("a", 0), p("b", 1, 1000)]),
    ).toThrow();
    expect(() =>
      allocateShares(1000, "percentages", [p("a", 0), p("b", 1, 10_000)]),
    ).toThrow();
  });

  it("rejects unknown split methods", () => {
    expect(() =>
      allocateShares(1000, "by_mood" as never, [p("a", 0)]),
    ).toThrow(/Unknown split method/);
  });
});
