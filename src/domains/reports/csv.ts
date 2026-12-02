/**
 * CSV export (PRD §5.7, BUILD_PLAN Phase 8).
 *
 * Three separate files — expenses, shares, settlements — so N-member
 * share data is never forced into two-person columns. UTF-8 with BOM,
 * RFC 4180 quoting, decimal rupee amounts, and spreadsheet formula
 * injection protection: any text cell beginning with =, +, - or @ is
 * prefixed with a single quote.
 *
 * Pure functions: the route handler supplies rows already loaded from
 * the server; recomputing balances from these files must reproduce
 * the in-app balances (covered by the Phase 6–8 E2E spec).
 */
import { formatPaiseAsInr } from "@/lib/money";

export interface CsvExpenseRow {
  id: string;
  date: string;
  description: string;
  merchant: string | null;
  category: string;
  payerName: string;
  amountPaise: number;
  splitMethod: string;
  createdBy: string;
  createdAt: string;
  deleted: boolean;
}

export interface CsvShareRow {
  expenseId: string;
  expenseDate: string;
  memberName: string;
  sharePaise: number;
  allocationOrder: number;
}

export interface CsvSettlementRow {
  id: string;
  date: string;
  payerName: string;
  payeeName: string;
  amountPaise: number;
  note: string | null;
  createdBy: string;
  createdAt: string;
  deleted: boolean;
}

function csvEscape(value: string): string {
  // Formula injection: prefix cells that start with =, +, - or @.
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

/** Decimal rupees with exactly two places, e.g. 1250.50 (PRD §5.7). */
export function paiseToDecimalRupees(paise: number): string {
  return (paise / 100).toFixed(2);
}

function toCsv(headers: string[], rows: string[][]): string {
  const lines = [
    headers.map(csvEscape).join(","),
    ...rows.map((r) => r.map(csvEscape).join(",")),
  ];
  // UTF-8 BOM so Excel opens the file as UTF-8.
  return `﻿${lines.join("\r\n")}\r\n`;
}

export function buildExpensesCsv(rows: CsvExpenseRow[]): string {
  return toCsv(
    [
      "id",
      "date",
      "description",
      "merchant",
      "category",
      "payer",
      "amount_rupees",
      "split_method",
      "created_by",
      "created_at",
      "deleted",
    ],
    rows.map((r) => [
      r.id,
      r.date,
      r.description,
      r.merchant ?? "",
      r.category,
      r.payerName,
      paiseToDecimalRupees(r.amountPaise),
      r.splitMethod,
      r.createdBy,
      r.createdAt,
      r.deleted ? "yes" : "no",
    ]),
  );
}

export function buildSharesCsv(rows: CsvShareRow[]): string {
  return toCsv(
    ["expense_id", "expense_date", "member", "share_rupees", "allocation_order"],
    rows.map((r) => [
      r.expenseId,
      r.expenseDate,
      r.memberName,
      paiseToDecimalRupees(r.sharePaise),
      String(r.allocationOrder),
    ]),
  );
}

export function buildSettlementsCsv(rows: CsvSettlementRow[]): string {
  return toCsv(
    [
      "id",
      "date",
      "payer",
      "payee",
      "amount_rupees",
      "note",
      "created_by",
      "created_at",
      "deleted",
    ],
    rows.map((r) => [
      r.id,
      r.date,
      r.payerName,
      r.payeeName,
      paiseToDecimalRupees(r.amountPaise),
      r.note ?? "",
      r.createdBy,
      r.createdAt,
      r.deleted ? "yes" : "no",
    ]),
  );
}

/** Display helper kept beside the exporters: en-IN grouped rupees. */
export function formatRupees(paise: number): string {
  return formatPaiseAsInr(paise);
}
