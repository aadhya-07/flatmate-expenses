/**
 * Phase 9 unit tests: OCR suggestion normalisation (pure, no engine).
 * The engine itself is covered by tests/integration/tesseract-ocr.test.ts.
 */
import { describe, expect, it } from "vitest";
import { normalizeOcrText, type OcrCategory } from "@/domains/ocr";

const CATEGORIES: OcrCategory[] = [
  { id: "cat-groceries", name: "Groceries" },
  { id: "cat-rent", name: "Rent" },
  { id: "cat-utilities", name: "Utilities" },
  { id: "cat-eating", name: "Eating out" },
  { id: "cat-travel", name: "Travel" },
  { id: "cat-other", name: "Other" },
];

const RECEIPT = `BIG BAZAAR
GROCERY RECEIPT
Date: 01/12/2026
Rice 1kg 120.00
Subtotal 220.00
TOTAL Rs. 1234.50
Thank you, visit again`;

describe("normalizeOcrText", () => {
  it("extracts merchant, total amount, date and category from a receipt", () => {
    const s = normalizeOcrText(RECEIPT, 0.92, CATEGORIES, "2026-12-02");
    expect(s.merchant?.value).toBe("BIG BAZAAR");
    expect(s.amountPaise?.value).toBe(123450);
    expect(s.expenseDate?.value).toBe("2026-12-01");
    expect(s.description?.value).toBe("BIG BAZAAR");
    expect(s.categoryId?.value).toBe("cat-groceries");
    expect(s.warnings).toEqual([]);
  });

  it("prefers the TOTAL line over subtotal and line items", () => {
    const s = normalizeOcrText(
      "MART\nSubtotal 220.00\nTax 18.00\nTOTAL 500.00",
      0.9,
      CATEGORIES,
      "2026-12-02",
    );
    expect(s.amountPaise?.value).toBe(50000);
  });

  it("does not suggest an amount when total lines disagree", () => {
    const s = normalizeOcrText(
      "MART\nTOTAL 500.00\nGRAND TOTAL 520.00",
      0.9,
      CATEGORIES,
      "2026-12-02",
    );
    expect(s.amountPaise).toBeUndefined();
    expect(s.warnings.join(" ")).toMatch(/more than one total/);
  });

  it("does not suggest an amount when several amounts appear without a total", () => {
    const s = normalizeOcrText("MART\nRice 120.00\nMilk 60.00", 0.9, CATEGORIES, "2026-12-02");
    expect(s.amountPaise).toBeUndefined();
    expect(s.warnings.join(" ")).toMatch(/No clear total/);
  });

  it("suggests the single amount when it is the only one on the receipt", () => {
    const s = normalizeOcrText("MART\nPaid 250.00", 0.9, CATEGORIES, "2026-12-02");
    expect(s.amountPaise?.value).toBe(25000);
  });

  it("leaves low-confidence fields blank instead of guessing", () => {
    const s = normalizeOcrText(RECEIPT, 0.5, CATEGORIES, "2026-12-02");
    expect(s.merchant).toBeUndefined();
    expect(s.amountPaise).toBeUndefined();
    expect(s.expenseDate).toBeUndefined();
  });

  it("returns only a warning when the whole page is unreadable", () => {
    const s = normalizeOcrText("garbage ### $$$", 0.2, CATEGORIES, "2026-12-02");
    expect(s.merchant).toBeUndefined();
    expect(s.warnings.length).toBeGreaterThan(0);
  });

  it("drops a future receipt date and warns", () => {
    const s = normalizeOcrText(
      "MART\nDate: 25/12/2026\nTOTAL 100.00",
      0.9,
      CATEGORIES,
      "2026-12-02",
    );
    expect(s.expenseDate).toBeUndefined();
    expect(s.warnings.join(" ")).toMatch(/future/);
  });

  it("parses ISO and named-month dates", () => {
    const iso = normalizeOcrText("MART\n2026-11-30\nTOTAL 100.00", 0.9, CATEGORIES, "2026-12-02");
    expect(iso.expenseDate?.value).toBe("2026-11-30");
    const named = normalizeOcrText("MART\n28 Nov 2026\nTOTAL 100.00", 0.9, CATEGORIES, "2026-12-02");
    expect(named.expenseDate?.value).toBe("2026-11-28");
  });

  it("rejects impossible dates", () => {
    const s = normalizeOcrText("MART\nDate: 31/02/2026\nTOTAL 100.00", 0.9, CATEGORIES, "2026-12-02");
    expect(s.expenseDate).toBeUndefined();
  });

  it("matches category keywords and skips unknown merchants", () => {
    const restaurant = normalizeOcrText(
      "PIZZA HUT\nTOTAL 450.00",
      0.9,
      CATEGORIES,
      "2026-12-02",
    );
    expect(restaurant.categoryId?.value).toBe("cat-eating");
    const unknown = normalizeOcrText("XYZ TRADERS\nTOTAL 100.00", 0.9, CATEGORIES, "2026-12-02");
    expect(unknown.categoryId).toBeUndefined();
    expect(unknown.merchant?.value).toBe("XYZ TRADERS");
  });

  it("skips generic header lines when picking the merchant", () => {
    const s = normalizeOcrText(
      "TAX INVOICE\nSHARMA STORES\nTOTAL 100.00",
      0.9,
      CATEGORIES,
      "2026-12-02",
    );
    expect(s.merchant?.value).toBe("SHARMA STORES");
  });

  it("rejects amounts outside the allowed range", () => {
    const s = normalizeOcrText("MART\nTOTAL 99999999.00", 0.9, CATEGORIES, "2026-12-02");
    expect(s.amountPaise).toBeUndefined();
  });
});
