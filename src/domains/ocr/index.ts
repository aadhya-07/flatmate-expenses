/**
 * Receipt OCR — pure suggestion normalisation (Phase 9).
 *
 * The OCR provider (src/server/ocr/tesseract.ts) returns raw text plus a
 * mean word confidence. This module turns that untrusted text into
 * editable expense suggestions — nothing here creates or changes an
 * expense, and nothing is ever auto-saved (PRD R13, E22; ARCH §10).
 *
 * Rules:
 * - A field is suggested only when its confidence is at or above
 *   OCR_CONFIDENCE_THRESHOLD; anything below is left blank for the
 *   user — never guessed.
 * - Amount: prefer an explicit total line ("TOTAL", "GRAND TOTAL",
 *   "AMOUNT PAYABLE", "TO PAY"). If several total lines disagree, or
 *   there is no total line and more than one distinct amount, the
 *   amount is ambiguous and is NOT suggested (ARCH §10: do not accept
 *   an extracted total when subtotal, tax and total are ambiguous).
 * - Date: must be a real calendar date, on or before today (IST), and
 *   not before 2020-01-01. Future or unparseable dates are dropped.
 * - Merchant: first plausible text line, cleaned up. Lines that are
 *   only numbers, dates or generic receipt words are skipped.
 * - Category: keyword match against the household's own category
 *   names — never invented, never a guess from line items.
 */

import { parseInrToPaise } from "@/lib/money";
import { todayIST } from "@/lib/dates";

export const OCR_CONFIDENCE_THRESHOLD = 0.6;
export const OCR_MIN_MEAN_CONFIDENCE = 0.4;

export interface OcrFieldSuggestion<T> {
  value: T;
  /** 0–1 confidence for this field. */
  confidence: number;
}

export interface OcrSuggestions {
  merchant?: OcrFieldSuggestion<string>;
  amountPaise?: OcrFieldSuggestion<number>;
  expenseDate?: OcrFieldSuggestion<string>; // YYYY-MM-DD
  description?: OcrFieldSuggestion<string>;
  categoryId?: OcrFieldSuggestion<string>;
  /** Human-readable notes for fields that were seen but not suggested. */
  warnings: string[];
}

export interface OcrCategory {
  id: string;
  name: string;
}

const TOTAL_LABELS = ["grand total", "amount payable", "to pay", "balance due", "net total", "total"];
/** A line is a total line only when it carries a total label as its own word — "Subtotal" does not count. */
function isTotalLine(line: string): boolean {
  const lower = line.toLowerCase();
  if (lower.includes("subtotal")) return false;
  return TOTAL_LABELS.some((label) => new RegExp(`\\b${label}\\b`).test(lower));
}
const GENERIC_LINES = ["receipt", "tax invoice", "invoice", "cash memo", "bill", "thank you", "visit again", "gstin", "gst no"];

/** Words that look like a merchant line rather than a number/date line. */
function isPlausibleMerchant(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 2 || trimmed.length > 120) return false;
  const lower = trimmed.toLowerCase();
  if (GENERIC_LINES.some((g) => lower === g || lower.startsWith(`${g} `))) return false;
  if (!/[A-Za-z]{2,}/.test(trimmed)) return false;
  // Mostly digits / currency / punctuation is not a merchant name.
  const letters = (trimmed.match(/[A-Za-z]/g) ?? []).length;
  if (letters < trimmed.length * 0.4) return false;
  return true;
}

function cleanMerchant(line: string): string {
  return line
    .trim()
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 120);
}

/** All money-like tokens on one line, as paise, in order of appearance. */
function amountsOnLine(line: string): number[] {
  const out: number[] = [];
  const re = /(?:₹|Rs\.?|INR)?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{2})|\d+\.\d{2}|\d+)/g;
  for (const m of line.matchAll(re)) {
    try {
      const paise = parseInrToPaise(m[1]);
      if (paise >= 1 && paise <= 100_000_000) out.push(paise);
    } catch {
      // Not a parseable amount — ignore this token.
    }
  }
  return out;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function isRealDate(y: number, m: number, d: number): boolean {
  if (y < 2020 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function toIso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** First plausible calendar date in a line, or null. */
function dateOnLine(line: string): string | null {
  const numeric = line.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (numeric) {
    const a = Number(numeric[1]);
    const b = Number(numeric[2]);
    const y = Number(numeric[3]);
    // DD/MM/YYYY (Indian receipts); YYYY-MM-DD handled below.
    if (isRealDate(y, b, a)) return toIso(y, b, a);
    if (isRealDate(y, a, b)) return toIso(y, a, b);
  }
  const iso = line.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (isRealDate(y, m, d)) return toIso(y, m, d);
  }
  const named = line.match(/(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})/);
  if (named) {
    const m = MONTHS[named[2].toLowerCase().slice(0, 3)];
    if (m) {
      const y = Number(named[3]);
      const d = Number(named[1]);
      if (isRealDate(y, m, d)) return toIso(y, m, d);
    }
  }
  return null;
}

const CATEGORY_KEYWORDS: Array<{ keywords: string[]; name: string }> = [
  { name: "Groceries", keywords: ["grocer", "supermarket", "mart", "bazaar", "vegetable", "fruit", "kirana", "provision"] },
  { name: "Eating out", keywords: ["restaurant", "cafe", "coffee", "pizza", "burger", "dhaba", "food", "eatery", "bakery"] },
  { name: "Utilities", keywords: ["electricity", "water bill", "wifi", "broadband", "gas", "recharge", "mobile bill"] },
  { name: "Rent", keywords: ["rent"] },
  { name: "Travel", keywords: ["cab", "taxi", "uber", "ola", "metro", "petrol", "fuel", "railway", "flight"] },
];

function suggestCategoryId(text: string, categories: OcrCategory[]): string | null {
  const haystack = text.toLowerCase();
  for (const entry of CATEGORY_KEYWORDS) {
    if (entry.keywords.some((k) => haystack.includes(k))) {
      const match = categories.find((c) => c.name.toLowerCase() === entry.name.toLowerCase());
      if (match) return match.id;
    }
  }
  return null;
}

/**
 * Turn raw OCR text into expense suggestions.
 *
 * `lineConfidence` maps each raw line (exact string) to its 0–1 mean
 * word confidence; lines without an entry fall back to the page mean.
 * `meanConfidence` is the whole-page mean.
 */
export function normalizeOcrText(
  rawText: string,
  meanConfidence: number,
  categories: OcrCategory[],
  today: string = todayIST(),
  lineConfidence: Map<string, number> = new Map(),
): OcrSuggestions {
  const warnings: string[] = [];
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0 || meanConfidence < OCR_MIN_MEAN_CONFIDENCE) {
    return { warnings: ["Couldn't read this receipt clearly — enter the details manually."] };
  }

  const suggestions: OcrSuggestions = { warnings };
  const atThreshold = (conf: number) => conf >= OCR_CONFIDENCE_THRESHOLD;
  const confFor = (line: string) => lineConfidence.get(line) ?? meanConfidence;

  // Merchant: first plausible line.
  for (const line of lines) {
    if (isPlausibleMerchant(line)) {
      const merchant = cleanMerchant(line);
      if (merchant.length >= 2 && atThreshold(confFor(line))) {
        suggestions.merchant = { value: merchant, confidence: confFor(line) };
        suggestions.description = { value: merchant, confidence: confFor(line) };
        break;
      }
    }
  }

  // Amount: an explicit total line wins; without one, suggest only
  // when exactly one distinct amount appears in the whole receipt.
  const totalLineAmounts: Array<{ paise: number; confidence: number }> = [];
  for (const line of lines) {
    if (isTotalLine(line)) {
      for (const paise of amountsOnLine(line)) {
        totalLineAmounts.push({ paise, confidence: confFor(line) });
      }
    }
  }
  const distinctTotals = [...new Set(totalLineAmounts.map((t) => t.paise))];
  if (distinctTotals.length === 1) {
    const entry = totalLineAmounts[0];
    if (atThreshold(entry.confidence)) {
      suggestions.amountPaise = { value: entry.paise, confidence: entry.confidence };
    }
  } else if (distinctTotals.length > 1) {
    warnings.push("The receipt has more than one total — enter the amount manually.");
  } else {
    const allAmounts = [...new Set(lines.flatMap((l) => amountsOnLine(l)))];
    if (allAmounts.length === 1) {
      if (atThreshold(meanConfidence)) {
        suggestions.amountPaise = { value: allAmounts[0], confidence: meanConfidence };
      }
    } else if (allAmounts.length > 1) {
      warnings.push("No clear total on the receipt — enter the amount manually.");
    }
  }

  // Date: a labelled "date" line wins, otherwise the first valid date
  // that is not in the future.
  let foundDate: { value: string; confidence: number } | null = null;
  for (const line of lines) {
    if (/date/i.test(line)) {
      const d = dateOnLine(line);
      if (d) {
        foundDate = { value: d, confidence: confFor(line) };
        break;
      }
    }
  }
  if (!foundDate) {
    for (const line of lines) {
      const d = dateOnLine(line);
      if (d) {
        foundDate = { value: d, confidence: confFor(line) };
        break;
      }
    }
  }
  if (foundDate) {
    if (foundDate.value <= today) {
      if (atThreshold(foundDate.confidence)) {
        suggestions.expenseDate = foundDate;
      }
    } else {
      warnings.push("The receipt date is in the future — enter the date manually.");
    }
  }

  // Category: keyword match on merchant + full text; only when the
  // household actually has a category with that name.
  const categoryId = suggestCategoryId(
    `${suggestions.merchant?.value ?? ""}\n${rawText}`,
    categories,
  );
  if (categoryId && atThreshold(meanConfidence)) {
    suggestions.categoryId = { value: categoryId, confidence: meanConfidence };
  }

  return suggestions;
}
