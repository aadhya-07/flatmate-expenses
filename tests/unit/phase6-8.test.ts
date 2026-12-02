/**
 * Phase 7 receipt validation + Phase 6 UPI link + Phase 8 CSV tests.
 * Pure modules only — no DB, no React.
 */
import { describe, expect, it } from "vitest";
import {
  buildUpiLink,
  resultingPositions,
} from "@/domains/settlements";
import {
  detectReceiptMimeType,
  readImageDimensions,
  sanitizeReceiptFilename,
  validateReceiptFile,
  RECEIPT_MAX_BYTES,
} from "@/domains/receipts";
import {
  buildExpensesCsv,
  buildSettlementsCsv,
  buildSharesCsv,
  paiseToDecimalRupees,
} from "@/domains/reports/csv";
import {
  budgetSchema,
  recurringTemplateSchema,
  settlementSchema,
} from "@/lib/validation";

function pngBytes(width: number, height: number): Uint8Array {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  out.set([0, 0, 0, 13], 8);
  out.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  const view = new DataView(out.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return out;
}

function jpegBytes(width: number, height: number): Uint8Array {
  // SOI, APP0 (length 16), SOF0 with height/width.
  const out = new Uint8Array(2 + 2 + 2 + 14 + 2 + 2 + 1 + 2 + 2 + 3);
  let o = 0;
  out[o++] = 0xff; out[o++] = 0xd8; // SOI
  out[o++] = 0xff; out[o++] = 0xe0; // APP0
  out[o++] = 0x00; out[o++] = 0x10; // length 16
  for (let i = 0; i < 14; i += 1) out[o++] = 0;
  out[o++] = 0xff; out[o++] = 0xc0; // SOF0
  out[o++] = 0x00; out[o++] = 0x11; // length 17
  out[o++] = 8; // precision
  out[o++] = (height >> 8) & 0xff; out[o++] = height & 0xff;
  out[o++] = (width >> 8) & 0xff; out[o++] = width & 0xff;
  out[o++] = 3; out[o++] = 1; out[o++] = 0x11;
  return out;
}

describe("receipt validation (Phase 7)", () => {
  it("detects PNG/JPEG from magic bytes, not the declared type", () => {
    expect(detectReceiptMimeType(pngBytes(100, 50))).toBe("image/png");
    expect(detectReceiptMimeType(jpegBytes(640, 480))).toBe("image/jpeg");
    expect(detectReceiptMimeType(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it("reads dimensions from PNG and JPEG headers", () => {
    expect(readImageDimensions(pngBytes(100, 50), "image/png")).toEqual({ width: 100, height: 50 });
    expect(readImageDimensions(jpegBytes(640, 480), "image/jpeg")).toEqual({ width: 640, height: 480 });
  });

  it("accepts a valid PNG and returns the detected MIME + safe name", () => {
    const res = validateReceiptFile(pngBytes(100, 50), "image/png", "my receipt (1).png");
    expect(res.ok).toBe(true);
    expect(res.mime).toBe("image/png");
    expect(res.dimensions).toEqual({ width: 100, height: 50 });
    expect(res.safeName).toBe("my_receipt_1_.png");
  });

  it("rejects a declared type that does not match the bytes", () => {
    const res = validateReceiptFile(pngBytes(10, 10), "image/jpeg", "x.png");
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/image\/png, not image\/jpeg/);
  });

  it("rejects non-image bytes and oversized files", () => {
    expect(validateReceiptFile(new Uint8Array([1, 2, 3]), "image/png", "x.png").ok).toBe(false);
    const big = new Uint8Array(RECEIPT_MAX_BYTES + 1);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    expect(validateReceiptFile(big, "image/png", "x.png").ok).toBe(false);
  });

  it("rejects absurd dimensions", () => {
    const res = validateReceiptFile(pngBytes(9000, 10), "image/png", "x.png");
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/too large/);
  });

  it("sanitizes filenames (no path traversal)", () => {
    expect(sanitizeReceiptFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeReceiptFilename("a/b\\c.png")).toBe("c.png");
    expect(sanitizeReceiptFilename("")).toBe("receipt");
  });
});

describe("UPI link + resulting positions (Phase 6)", () => {
  it("builds the exact upi://pay link from PRD §5.6", () => {
    const link = buildUpiLink("aarav@okhdfcbank", "Aarav Sharma", 35000, "Groceries");
    expect(link).toBe(
      "upi://pay?pa=aarav%40okhdfcbank&pn=Aarav+Sharma&am=350.00&cu=INR&tn=Groceries",
    );
  });

  it("defaults the transaction note and returns null without a UPI ID", () => {
    expect(buildUpiLink("a@b", "A", 100, "")).toContain("tn=Flat+settle+up");
    expect(buildUpiLink(null, "A", 100)).toBeNull();
    expect(buildUpiLink("", "A", 100)).toBeNull();
  });

  it("overpayment flips the positions (payer +, payee −)", () => {
    const current = new Map([["meera", -35000], ["aarav", 35000]]);
    const next = resultingPositions(current, "meera", "aarav", 45000);
    expect(next.get("meera")).toBe(10000);
    expect(next.get("aarav")).toBe(-10000);
  });
});

describe("CSV export (Phase 8)", () => {
  it("formats decimal rupees and starts with a UTF-8 BOM", () => {
    expect(paiseToDecimalRupees(125050)).toBe("1250.50");
    const csv = buildExpensesCsv([
      {
        id: "e1", date: "2026-12-01", description: "Groceries", merchant: null,
        category: "Groceries", payerName: "Aarav", amountPaise: 125050,
        splitMethod: "equal_all", createdBy: "Aarav", createdAt: "2026-12-01T00:00:00Z",
        deleted: false,
      },
    ]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain("1250.50");
  });

  it("prefixes formula-injection cells and quotes commas/quotes", () => {
    const csv = buildExpensesCsv([
      {
        id: "e1", date: "2026-12-01", description: "=2+2, \"evil\"", merchant: "@mention",
        category: "Groceries", payerName: "Aarav", amountPaise: 100,
        splitMethod: "equal_all", createdBy: "Aarav", createdAt: "2026-12-01T00:00:00Z",
        deleted: false,
      },
    ]);
    expect(csv).toContain("'=2+2");
    expect(csv).toContain("'@mention");
    expect(csv).toContain('""evil""');
  });

  it("shares and settlements files carry the right columns", () => {
    const shares = buildSharesCsv([
      { expenseId: "e1", expenseDate: "2026-12-01", memberName: "Meera", sharePaise: 33333, allocationOrder: 1 },
    ]);
    expect(shares).toContain("expense_id,expense_date,member,share_rupees,allocation_order");
    expect(shares).toContain("333.33");
    const settlements = buildSettlementsCsv([
      {
        id: "s1", date: "2026-12-02", payerName: "Meera", payeeName: "Aarav",
        amountPaise: 35000, note: null, createdBy: "Meera", createdAt: "2026-12-02T00:00:00Z",
        deleted: false,
      },
    ]);
    expect(settlements).toContain("id,date,payer,payee,amount_rupees,note,created_by,created_at,deleted");
    expect(settlements).toContain("350.00");
  });
});

describe("Phase 6–8 validation schemas", () => {
  const memberA = "11111111-1111-4111-8111-111111111111";
  const memberB = "22222222-2222-4222-8222-222222222222";
  const memberC = "33333333-3333-4333-8333-333333333333";

  it("settlement: same payer/payee rejected, future date rejected, note >200 rejected", () => {
    const base = {
      amount: "100.00", payerMemberId: memberA, payeeMemberId: memberB,
      settlementDate: "2026-12-01", note: "",
    };
    expect(settlementSchema.safeParse(base).success).toBe(true);
    expect(
      settlementSchema.safeParse({ ...base, payeeMemberId: memberA }).success,
    ).toBe(false);
    expect(
      settlementSchema.safeParse({ ...base, settlementDate: "2999-01-01" }).success,
    ).toBe(false);
    expect(
      settlementSchema.safeParse({ ...base, note: "x".repeat(201) }).success,
    ).toBe(false);
  });

  it("template: due day 29 rejected, custom shares must equal the amount", () => {
    const base = {
      name: "Wi-Fi", amount: "999.00", categoryId: memberA, dueDay: 5,
      splitMethod: "equal_all" as const,
      participants: [
        { memberId: memberA, allocationOrder: 0 },
        { memberId: memberB, allocationOrder: 1 },
      ],
    };
    expect(recurringTemplateSchema.safeParse(base).success).toBe(true);
    expect(recurringTemplateSchema.safeParse({ ...base, dueDay: 29 }).success).toBe(false);
    expect(
      recurringTemplateSchema.safeParse({
        ...base,
        splitMethod: "custom_amounts" as const,
        participants: [
          { memberId: memberA, allocationOrder: 0, inputValue: 50000 },
          { memberId: memberB, allocationOrder: 1, inputValue: 40000 },
        ],
      }).success,
    ).toBe(false);
    expect(
      recurringTemplateSchema.safeParse({
        ...base,
        splitMethod: "percentages" as const,
        participants: [
          { memberId: memberA, allocationOrder: 0, inputValue: 6000 },
          { memberId: memberB, allocationOrder: 1, inputValue: 3000 },
          { memberId: memberC, allocationOrder: 2, inputValue: 1000 },
        ],
      }).success,
    ).toBe(true);
  });

  it("budget: ₹0 allowed, above ₹10,00,000 rejected", () => {
    expect(
      budgetSchema.safeParse({ categoryId: memberA, month: "2026-12-01", cap: "0.00" }).success,
    ).toBe(true);
    expect(
      budgetSchema.safeParse({ categoryId: memberA, month: "2026-12-01", cap: "1000000.01" }).success,
    ).toBe(false);
    expect(
      budgetSchema.safeParse({ categoryId: memberA, month: "2026-12-15", cap: "100.00" }).success,
    ).toBe(false);
  });
});
