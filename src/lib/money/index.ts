/**
 * Money helpers — integer paise only (PRD R1, DATA_MODEL §1).
 *
 * No `parseFloat(value) * 100` anywhere: rupee strings are parsed with
 * decimal-string arithmetic (BigInt), so values like "0.29" never lose
 * a paise to binary floating point. Formatting divides by 100 only for
 * display, which is exact for safe-integer paise within the product
 * limits.
 */
import type { Paise } from "@/types";

/** ₹0.01 — the smallest valid expense amount. */
export const MIN_AMOUNT_PAISE: Paise = 1;
/** ₹10,00,000.00 — the largest valid expense amount (PRD field limits). */
export const MAX_AMOUNT_PAISE: Paise = 100_000_000;
/** 100% expressed in integer basis points (DATA_MODEL §5.4). */
export const BASIS_POINTS_TOTAL = 10_000;

function assertSafePaise(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer number of paise.`);
  }
}

/**
 * Parse a rupee amount string into integer paise.
 *
 * Accepts pasted amounts like "₹1,250.5" (PRD E18): strips ₹, commas and
 * spaces, allows at most two decimal places. Anything else — letters,
 * a second decimal point, more than two decimals, negatives, zero, or
 * an amount outside 1–100,000,000 paise — is rejected, never silently
 * rounded or adjusted.
 */
export function parseInrToPaise(input: string): Paise {
  if (typeof input !== "string") {
    throw new Error("Amount must be a string.");
  }
  const cleaned = input.replace(/[₹,\s]/g, "");
  // Whole part optional (".5" style), fraction at most two digits.
  const m = /^(\d*)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m || cleaned === "" || cleaned === ".") {
    throw new Error(
      `Invalid amount "${input}": expected a rupee amount with at most two decimal places.`,
    );
  }
  const whole = m[1] === "" ? "0" : m[1];
  const fraction = (m[2] ?? "").padEnd(2, "0");
  const paiseBig = BigInt(whole) * 100n + BigInt(fraction);
  if (paiseBig < BigInt(MIN_AMOUNT_PAISE) || paiseBig > BigInt(MAX_AMOUNT_PAISE)) {
    throw new Error(
      `Amount "${input}" is outside the allowed range ₹0.01–₹10,00,000.00.`,
    );
  }
  const paise = Number(paiseBig);
  assertSafePaise(paise, "Amount");
  return paise;
}

const inrFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
});

/**
 * Format integer paise as INR with en-IN grouping, e.g. ₹1,23,456.50.
 * Accepts negative paise (a member who owes) — the sign is preserved.
 */
export function formatPaiseAsInr(amountPaise: Paise): string {
  assertSafePaise(amountPaise, "Amount");
  return inrFormatter.format(amountPaise / 100);
}
