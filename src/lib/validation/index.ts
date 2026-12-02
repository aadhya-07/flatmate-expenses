/**
 * Zod schemas at trust boundaries (ARCHITECTURE §2, PRD field limits,
 * DECISIONS.md). Every server action re-validates with these — client
 * validation is only for helpful inline errors.
 */
import { z } from "zod";
import { isFutureDateIST, isValidISODate, todayIST } from "@/lib/dates";
import { MAX_AMOUNT_PAISE, MIN_AMOUNT_PAISE, parseInrToPaise } from "@/lib/money";
import type { SplitMethod } from "@/types";

export const INVITE_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;

export function normalizeInviteCode(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase();
}

export const signupSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1, "Enter your name.")
    .max(50, "Name must be at most 50 characters."),
  email: z.string().trim().email("Enter a valid email address."),
  password: z.string().min(8, "Password must be at least 8 characters."),
});

export const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

export const resetRequestSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
});

export const updatePasswordSchema = z.object({
  password: z.string().min(8, "Password must be at least 8 characters."),
});

export const householdNameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter a household name.")
    .max(60, "Household name must be at most 60 characters."),
});

export const joinCodeSchema = z.object({
  code: z
    .string()
    .transform((v) => normalizeInviteCode(v))
    .refine((v) => INVITE_CODE_RE.test(v), {
      message: "That code didn't work",
    }),
});

export const profileSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1, "Enter your name.")
    .max(50, "Name must be at most 50 characters."),
  upiId: z
    .string()
    .trim()
    .max(255, "UPI ID is too long.")
    .refine((v) => v === "" || /^[^@\s]+@[^@\s]+$/.test(v), {
      message: "UPI ID looks like something@something.",
    }),
});

export const groupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter a group name.")
    .max(50, "Group name must be at most 50 characters."),
  memberIds: z.array(z.string().uuid()).min(1, "Pick at least one member."),
});

const splitMethodSchema = z.enum([
  "equal_all",
  "equal_selected",
  "custom_amounts",
  "percentages",
]) as z.ZodType<SplitMethod>;

const participantInputSchema = z.object({
  memberId: z.string().uuid(),
  allocationOrder: z.number().int().min(0),
  /** Paise for custom_amounts, basis points for percentages. */
  inputValue: z.number().int().min(0).optional(),
});

/**
 * Expense form payload. The amount arrives as a rupee string and is
 * parsed to integer paise here (never parseFloat * 100). Shares are
 * NOT trusted: the server recomputes them with allocateShares and
 * the SQL function recomputes them again before commit.
 */
export const expenseSchema = z
  .object({
    amount: z
      .string()
      .trim()
      .min(1, "Enter an amount.")
      .refine(
        (v) => {
          try {
            parseInrToPaise(v);
            return true;
          } catch {
            return false;
          }
        },
        { message: "Enter a valid amount up to ₹10,00,000.00." },
      )
      .transform((v) => parseInrToPaise(v)),
    description: z
      .string()
      .trim()
      .min(1, "Enter a description.")
      .max(120, "Description must be at most 120 characters."),
    merchant: z.string().trim().max(120, "Merchant must be at most 120 characters.").optional().default(""),
    categoryId: z.string().uuid("Pick a category."),
    expenseDate: z
      .string()
      .refine((v) => isValidISODate(v), { message: "Pick a valid date." })
      .refine((v) => !isFutureDateIST(v), {
        message: "Date cannot be in the future.",
      }),
    paidByMemberId: z.string().uuid(),
    splitMethod: splitMethodSchema,
    participants: z.array(participantInputSchema).min(1, "Pick at least one participant."),
    participantGroupId: z.string().uuid().nullable().optional(),
  })
  .superRefine((v, ctx) => {
    // Method-specific totals, checked before the server recomputes.
    if (v.splitMethod === "custom_amounts") {
      const total = v.participants.reduce((s, p) => s + (p.inputValue ?? 0), 0);
      if (total !== v.amount) {
        ctx.addIssue({
          code: "custom",
          message: `Custom shares total ₹${(total / 100).toFixed(2)} but the expense is ₹${(v.amount / 100).toFixed(2)}. Amounts must match exactly.`,
          path: ["participants"],
        });
      }
    }
    if (v.splitMethod === "percentages") {
      const total = v.participants.reduce((s, p) => s + (p.inputValue ?? 0), 0);
      if (total !== 10_000) {
        ctx.addIssue({
          code: "custom",
          message: "Percentages must total 100%.",
          path: ["participants"],
        });
      }
    }
    const ids = new Set(v.participants.map((p) => p.memberId));
    if (ids.size !== v.participants.length) {
      ctx.addIssue({ code: "custom", message: "Duplicate participants.", path: ["participants"] });
    }
  });

export type ExpenseFormInput = z.infer<typeof expenseSchema>;

export function todayISODate(): string {
  return todayIST();
}

export function isAmountInRange(paise: number): boolean {
  return paise >= MIN_AMOUNT_PAISE && paise <= MAX_AMOUNT_PAISE;
}

/** Shared date rule: a real ISO date, never in the future (PRD R10). */
const recordDateSchema = z
  .string()
  .refine((v) => isValidISODate(v), { message: "Pick a valid date." })
  .refine((v) => !isFutureDateIST(v), {
    message: "Date cannot be in the future.",
  });

/**
 * Settlement form payload (PRD §5.6, DATA_MODEL §4.12): explicit
 * payer/payee pair, amount 1–100,000,000 paise, note 0–200 chars.
 * An amount above the suggestion is allowed — the UI confirms it;
 * the schema only enforces the hard limits.
 */
export const settlementSchema = z
  .object({
    amount: z
      .string()
      .trim()
      .min(1, "Enter an amount.")
      .refine(
        (v) => {
          try {
            parseInrToPaise(v);
            return true;
          } catch {
            return false;
          }
        },
        { message: "Enter a valid amount up to ₹10,00,000.00." },
      )
      .transform((v) => parseInrToPaise(v)),
    payerMemberId: z.string().uuid(),
    payeeMemberId: z.string().uuid(),
    settlementDate: recordDateSchema,
    note: z.string().trim().max(200, "Note must be at most 200 characters.").default(""),
  })
  .superRefine((v, ctx) => {
    if (v.payerMemberId === v.payeeMemberId) {
      ctx.addIssue({
        code: "custom",
        message: "Payer and payee must be different members.",
        path: ["payeeMemberId"],
      });
    }
  });

export type SettlementFormInput = z.infer<typeof settlementSchema>;

/**
 * Method-specific participant totals, shared by expenses and recurring
 * templates: custom shares must equal the amount, percentages must
 * total 10,000 basis points, no duplicates. The server / SQL function
 * recomputes and re-validates before commit.
 */
export function checkSplitTotals(
  splitMethod: SplitMethod,
  amountPaise: number,
  participants: Array<{ memberId: string; inputValue?: number }>,
  ctx: z.RefinementCtx,
): void {
  if (splitMethod === "custom_amounts") {
    const total = participants.reduce((s, p) => s + (p.inputValue ?? 0), 0);
    if (total !== amountPaise) {
      ctx.addIssue({
        code: "custom",
        message: `Custom shares total ₹${(total / 100).toFixed(2)} but the amount is ₹${(amountPaise / 100).toFixed(2)}. Amounts must match exactly.`,
        path: ["participants"],
      });
    }
  }
  if (splitMethod === "percentages") {
    const total = participants.reduce((s, p) => s + (p.inputValue ?? 0), 0);
    if (total !== 10_000) {
      ctx.addIssue({
        code: "custom",
        message: "Percentages must total 100%.",
        path: ["participants"],
      });
    }
  }
  const ids = new Set(participants.map((p) => p.memberId));
  if (ids.size !== participants.length) {
    ctx.addIssue({ code: "custom", message: "Duplicate participants.", path: ["participants"] });
  }
}

/** Recurring bill template (PRD §5.5, DATA_MODEL §4.13): due day 1–28. */
export const recurringTemplateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Enter a bill name.")
      .max(120, "Bill name must be at most 120 characters."),
    amount: z
      .string()
      .trim()
      .min(1, "Enter an amount.")
      .refine(
        (v) => {
          try {
            parseInrToPaise(v);
            return true;
          } catch {
            return false;
          }
        },
        { message: "Enter a valid amount up to ₹10,00,000.00." },
      )
      .transform((v) => parseInrToPaise(v)),
    categoryId: z.string().uuid("Pick a category."),
    dueDay: z
      .number()
      .int("Due day must be a whole day.")
      .min(1, "Due day must be 1–28.")
      .max(28, "Due day must be 1–28."),
    splitMethod: splitMethodSchema,
    participants: z.array(participantInputSchema).min(1, "Pick at least one participant."),
  })
  .superRefine((v, ctx) => checkSplitTotals(v.splitMethod, v.amount, v.participants, ctx));

export type RecurringTemplateFormInput = z.infer<typeof recurringTemplateSchema>;

/** Per-instance draft edit: amount and/or participants (draft only). */
export const recurringInstanceSchema = z
  .object({
    amount: z
      .string()
      .trim()
      .min(1, "Enter an amount.")
      .refine(
        (v) => {
          try {
            parseInrToPaise(v);
            return true;
          } catch {
            return false;
          }
        },
        { message: "Enter a valid amount up to ₹10,00,000.00." },
      )
      .transform((v) => parseInrToPaise(v)),
    splitMethod: splitMethodSchema,
    participants: z.array(participantInputSchema).min(1, "Pick at least one participant."),
  })
  .superRefine((v, ctx) => checkSplitTotals(v.splitMethod, v.amount, v.participants, ctx));

/** Category (PRD field limits): name 1–40 chars, unique case-insensitively. */
export const categorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Enter a category name.")
    .max(40, "Category name must be at most 40 characters."),
  icon: z.string().trim().max(40).optional().default(""),
  color: z.string().trim().max(20).optional().default(""),
});

/** Monthly budget cap: ₹0–₹10,00,000 per category per month (PRD). */
export const budgetSchema = z.object({
  categoryId: z.string().uuid("Pick a category."),
  month: z.string().regex(/^\d{4}-\d{2}-01$/, "Month must be the first day of a month."),
  cap: z
    .string()
    .trim()
    .min(1, "Enter a cap.")
    .refine(
      (v) => {
        const cleaned = v.replace(/[₹,\s]/g, "");
        if (!/^(\d*)(?:\.(\d{1,2}))?$/.test(cleaned) || cleaned === "" || cleaned === ".") return false;
        const whole = cleaned.split(".")[0] === "" ? "0" : cleaned.split(".")[0];
        const fraction = (cleaned.split(".")[1] ?? "").padEnd(2, "0");
        const paise = BigInt(whole) * 100n + BigInt(fraction);
        return paise >= 0n && paise <= 100_000_000n;
      },
      { message: "Enter a cap from ₹0.00 to ₹10,00,000.00." },
    )
    .transform((v) => {
      const cleaned = v.replace(/[₹,\s]/g, "");
      const whole = cleaned.split(".")[0] === "" ? "0" : cleaned.split(".")[0];
      const fraction = (cleaned.split(".")[1] ?? "").padEnd(2, "0");
      return Number(BigInt(whole) * 100n + BigInt(fraction));
    }),
});
