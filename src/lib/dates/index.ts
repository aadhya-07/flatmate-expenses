/**
 * IST date helpers (PRD R9, DATA_MODEL §8).
 *
 * All "today" and month-boundary logic uses Asia/Kolkata, never the
 * device timezone or clock. Calendar dates are plain "YYYY-MM-DD"
 * strings; timestamps (created_at etc.) are a separate concern and live
 * in the database as timestamptz.
 */

const IST_TIME_ZONE = "Asia/Kolkata";

const istDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: IST_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Today's calendar date in IST, "YYYY-MM-DD". */
export function todayIST(now: Date = new Date()): string {
  return istDateFormatter.format(now);
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True only for a real calendar date in YYYY-MM-DD form. */
export function isValidISODate(value: string): boolean {
  const m = ISO_DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function parseISODate(value: string): { year: number; month: number; day: number } {
  if (!isValidISODate(value)) {
    throw new Error(`Invalid ISO date "${value}": expected YYYY-MM-DD.`);
  }
  const [year, month, day] = value.split("-").map(Number);
  return { year, month, day };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function daysInMonth(year: number, month: number): number {
  // month is 1-based; day 0 of the next month is the last day of this one.
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** "YYYY-MM" for a calendar date. */
export function monthKey(isoDate: string): string {
  const { year, month } = parseISODate(isoDate);
  return `${year}-${pad2(month)}`;
}

/** First day of the month containing the given date. */
export function monthStartIST(isoDate: string): string {
  const { year, month } = parseISODate(isoDate);
  return `${year}-${pad2(month)}-01`;
}

/** Last day of the month containing the given date. */
export function monthEndIST(isoDate: string): string {
  const { year, month } = parseISODate(isoDate);
  return `${year}-${pad2(month)}-${pad2(daysInMonth(year, month))}`;
}

/**
 * Shift a calendar date by whole months, clamping the day to the target
 * month's length (e.g. 2026-01-31 + 1 month = 2026-02-28).
 */
export function addMonthsIST(isoDate: string, months: number): string {
  if (!Number.isSafeInteger(months)) {
    throw new Error("months must be a safe integer.");
  }
  const { year, month, day } = parseISODate(isoDate);
  const totalMonths = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths - targetYear * 12 + 1;
  const targetDay = Math.min(day, daysInMonth(targetYear, targetMonth));
  return `${targetYear}-${pad2(targetMonth)}-${pad2(targetDay)}`;
}

/**
 * The due date for a recurring bill in a given IST month. Due day is
 * restricted to 1–28 (PRD field limits) to avoid month-length edge cases.
 */
export function dueDateForMonth(
  year: number,
  month: number,
  dueDay: number,
): string {
  if (
    !Number.isSafeInteger(year) ||
    !Number.isSafeInteger(month) ||
    month < 1 ||
    month > 12
  ) {
    throw new Error(`Invalid year/month: ${year}-${month}.`);
  }
  if (!Number.isSafeInteger(dueDay) || dueDay < 1 || dueDay > 28) {
    throw new Error(`Due day must be an integer from 1 to 28, got ${dueDay}.`);
  }
  return `${year}-${pad2(month)}-${pad2(dueDay)}`;
}

/**
 * First day of an IST month, given a "YYYY-MM" key — the representation
 * used for recurring billing months (DATA_MODEL §4.15).
 */
export function billingMonthStart(monthKeyValue: string): string {
  if (!/^\d{4}-\d{2}$/.test(monthKeyValue)) {
    throw new Error(`Invalid month key "${monthKeyValue}": expected YYYY-MM.`);
  }
  const [year, month] = monthKeyValue.split("-").map(Number);
  if (month < 1 || month > 12) {
    throw new Error(`Invalid month key "${monthKeyValue}".`);
  }
  return `${year}-${pad2(month)}-01`;
}

/** True when the date is after today in IST (PRD R10: no future dates). */
export function isFutureDateIST(isoDate: string, now: Date = new Date()): boolean {
  parseISODate(isoDate); // validates
  return isoDate > todayIST(now);
}
