import { describe, expect, it } from "vitest";
import {
  formatPaiseAsInr,
  MAX_AMOUNT_PAISE,
  parseInrToPaise,
} from "@/lib/money";

describe("parseInrToPaise", () => {
  it.each([
    ["0.01", 1],
    ["1", 100],
    ["850", 85_000],
    ["₹850", 85_000],
    ["₹ 1,250.5", 125_050],
    ["₹1,250.50", 125_050],
    ["1,23,456.50", 12_345_650],
    ["₹10,00,000.00", 100_000_000],
    ["1000000", 100_000_000],
    [".5", 50],
    ["0.29", 29], // binary-float trap: 0.29 * 100 is 28.999…
    ["19.99", 1999],
    ["  ₹ 2,450.00  ", 245_000],
  ])("parses %s to %i paise", (input, expected) => {
    expect(parseInrToPaise(input)).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "₹",
    "abc",
    "12a",
    "1.234", // more than two decimals
    "1.23.4",
    "-5",
    "-₹100",
    "0",
    "0.00",
    "₹0",
    "10,00,000.01", // above the ₹10,00,000 maximum
    "1000000.01",
    "1e3",
    "₹1,250.5.0",
  ])("rejects %s", (input) => {
    expect(() => parseInrToPaise(input)).toThrow();
  });

  it("rejects amounts above the maximum", () => {
    expect(MAX_AMOUNT_PAISE).toBe(100_000_000);
    expect(() => parseInrToPaise("10000000")).toThrow(/outside the allowed range/);
  });
});

describe("formatPaiseAsInr", () => {
  it.each([
    [0, "₹0.00"],
    [1, "₹0.01"],
    [10_000, "₹100.00"],
    [85_000, "₹850.00"],
    [12_345_650, "₹1,23,456.50"],
    [100_000_000, "₹10,00,000.00"],
  ])("formats %i paise as %s", (paise, expected) => {
    expect(formatPaiseAsInr(paise)).toBe(expected);
  });

  it("preserves the sign for members who owe", () => {
    expect(formatPaiseAsInr(-35_000)).toBe("-₹350.00");
  });

  it("round-trips through parseInrToPaise", () => {
    for (const paise of [1, 99, 12_345, 1_000_000, 99_999_999]) {
      expect(parseInrToPaise(formatPaiseAsInr(paise))).toBe(paise);
    }
  });
});
