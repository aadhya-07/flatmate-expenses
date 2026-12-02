/**
 * Phase 4 — validation schemas (PRD field limits, DECISIONS.md).
 * Pure Zod parsing: no Supabase, no database.
 */
import { describe, expect, it } from "vitest";
import {
  expenseSchema,
  joinCodeSchema,
  loginSchema,
  normalizeInviteCode,
  profileSchema,
  signupSchema,
} from "@/lib/validation";
import { todayIST } from "@/lib/dates";

describe("normalizeInviteCode", () => {
  it("uppercases and strips spaces", () => {
    expect(normalizeInviteCode(" flat4b 8x ")).toBe("FLAT4B8X");
    expect(normalizeInviteCode("flat4b8x")).toBe("FLAT4B8X");
  });
});

describe("joinCodeSchema", () => {
  it("accepts a valid 8-char code from the PRD alphabet", () => {
    expect(joinCodeSchema.safeParse({ code: "flat4b8x" }).success).toBe(true);
  });
  it("rejects codes with I, O, 0 or 1, and short codes", () => {
    expect(joinCodeSchema.safeParse({ code: "FLAT4B0X" }).success).toBe(false);
    expect(joinCodeSchema.safeParse({ code: "FLAT" }).success).toBe(false);
    expect(joinCodeSchema.safeParse({ code: "FLAT4B8XX" }).success).toBe(false);
  });
});

describe("signupSchema", () => {
  it("requires display name, valid email and password >= 8", () => {
    expect(
      signupSchema.safeParse({ displayName: "Aarav", email: "a@example.com", password: "secret12" }).success,
    ).toBe(true);
    expect(
      signupSchema.safeParse({ displayName: "", email: "a@example.com", password: "secret12" }).success,
    ).toBe(false);
    expect(
      signupSchema.safeParse({ displayName: "Aarav", email: "not-an-email", password: "secret12" }).success,
    ).toBe(false);
    expect(
      signupSchema.safeParse({ displayName: "Aarav", email: "a@example.com", password: "short" }).success,
    ).toBe(false);
    // No phone field in the schema at all (DECISIONS.md).
    expect(
      signupSchema.safeParse({
        displayName: "Aarav",
        email: "a@example.com",
        password: "secret12",
        phone: "9876543210",
      }).success,
    ).toBe(true); // unknown keys are stripped, never required
  });
  it("caps display name at 50 chars", () => {
    expect(
      signupSchema.safeParse({ displayName: "x".repeat(51), email: "a@example.com", password: "secret12" }).success,
    ).toBe(false);
  });
});

describe("loginSchema", () => {
  it("requires a valid email and a non-empty password", () => {
    expect(loginSchema.safeParse({ email: "a@example.com", password: "x" }).success).toBe(true);
    expect(loginSchema.safeParse({ email: "a@example.com", password: "" }).success).toBe(false);
  });
});

describe("profileSchema", () => {
  it("accepts an empty UPI ID and validates something@something", () => {
    expect(profileSchema.safeParse({ displayName: "Aarav", upiId: "" }).success).toBe(true);
    expect(profileSchema.safeParse({ displayName: "Aarav", upiId: "aarav@okhdfc" }).success).toBe(true);
    expect(profileSchema.safeParse({ displayName: "Aarav", upiId: "not-a-upi" }).success).toBe(false);
  });
});

const baseExpense = {
  amount: "900.00",
  description: "Weekly groceries",
  merchant: "Nature's Basket",
  categoryId: "11111111-1111-4111-8111-111111111111",
  expenseDate: todayIST(),
  paidByMemberId: "11111111-1111-4111-8111-111111111111",
  splitMethod: "equal_all" as const,
  participants: [
    { memberId: "11111111-1111-4111-8111-111111111111", allocationOrder: 0 },
    { memberId: "22222222-2222-4222-8222-222222222222", allocationOrder: 1 },
    { memberId: "33333333-3333-4333-8333-333333333333", allocationOrder: 2 },
  ],
};

describe("expenseSchema", () => {
  it("parses a pasted rupee amount to integer paise", () => {
    const parsed = expenseSchema.safeParse({ ...baseExpense, amount: "₹1,250.5" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.amount).toBe(125050);
  });
  it("rejects future dates (PRD R10)", () => {
    expect(expenseSchema.safeParse({ ...baseExpense, expenseDate: "2999-01-01" }).success).toBe(false);
  });
  it("rejects amounts outside ₹0.01–₹10,00,000", () => {
    expect(expenseSchema.safeParse({ ...baseExpense, amount: "0" }).success).toBe(false);
    expect(expenseSchema.safeParse({ ...baseExpense, amount: "1000000.01" }).success).toBe(false);
  });
  it("rejects custom shares that do not sum exactly", () => {
    const bad = {
      ...baseExpense,
      splitMethod: "custom_amounts" as const,
      participants: [
        { memberId: "11111111-1111-4111-8111-111111111111", allocationOrder: 0, inputValue: 40000 },
        { memberId: "22222222-2222-4222-8222-222222222222", allocationOrder: 1, inputValue: 30000 },
        { memberId: "33333333-3333-4333-8333-333333333333", allocationOrder: 2, inputValue: 10000 },
      ],
    };
    expect(expenseSchema.safeParse(bad).success).toBe(false);
    const good = { ...bad, participants: [
      { memberId: "11111111-1111-4111-8111-111111111111", allocationOrder: 0, inputValue: 40000 },
      { memberId: "22222222-2222-4222-8222-222222222222", allocationOrder: 1, inputValue: 30000 },
      { memberId: "33333333-3333-4333-8333-333333333333", allocationOrder: 2, inputValue: 20000 },
    ]};
    expect(expenseSchema.safeParse(good).success).toBe(true);
  });
  it("rejects percentages that do not total 100% (10,000 bp)", () => {
    const bad = {
      ...baseExpense,
      splitMethod: "percentages" as const,
      participants: [
        { memberId: "11111111-1111-4111-8111-111111111111", allocationOrder: 0, inputValue: 5000 },
        { memberId: "22222222-2222-4222-8222-222222222222", allocationOrder: 1, inputValue: 3000 },
        { memberId: "33333333-3333-4333-8333-333333333333", allocationOrder: 2, inputValue: 1000 },
      ],
    };
    expect(expenseSchema.safeParse(bad).success).toBe(false);
    const good = { ...bad, participants: [
      { memberId: "11111111-1111-4111-8111-111111111111", allocationOrder: 0, inputValue: 5000 },
      { memberId: "22222222-2222-4222-8222-222222222222", allocationOrder: 1, inputValue: 3000 },
      { memberId: "33333333-3333-4333-8333-333333333333", allocationOrder: 2, inputValue: 2000 },
    ]};
    expect(expenseSchema.safeParse(good).success).toBe(true);
  });
  it("rejects duplicate participants and empty participant lists", () => {
    expect(
      expenseSchema.safeParse({
        ...baseExpense,
        participants: [
          { memberId: "11111111-1111-4111-8111-111111111111", allocationOrder: 0 },
          { memberId: "11111111-1111-4111-8111-111111111111", allocationOrder: 1 },
        ],
      }).success,
    ).toBe(false);
    expect(expenseSchema.safeParse({ ...baseExpense, participants: [] }).success).toBe(false);
  });
});
