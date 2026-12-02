import { describe, expect, it } from "vitest";
import {
  addMonthsIST,
  billingMonthStart,
  dueDateForMonth,
  isFutureDateIST,
  isValidISODate,
  monthEndIST,
  monthKey,
  monthStartIST,
  todayIST,
} from "@/lib/dates";

describe("todayIST", () => {
  it("uses Asia/Kolkata, not UTC", () => {
    // 18:30 UTC is 00:00 IST the next day.
    expect(todayIST(new Date("2026-12-01T18:30:00Z"))).toBe("2026-12-02");
    // 18:29 UTC is still 23:59 IST the same day.
    expect(todayIST(new Date("2026-12-01T18:29:00Z"))).toBe("2026-12-01");
  });

  it("returns a valid YYYY-MM-DD date", () => {
    expect(todayIST()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(isValidISODate(todayIST())).toBe(true);
  });
});

describe("isValidISODate", () => {
  it.each(["2026-12-01", "2024-02-29", "2000-02-29"])("accepts %s", (d) => {
    expect(isValidISODate(d)).toBe(true);
  });
  it.each([
    "2026-02-29", // 2026 is not a leap year
    "2026-13-01",
    "2026-00-10",
    "2026-04-31",
    "01-12-2026",
    "2026/12/01",
    "2026-12-1",
    "",
  ])("rejects %s", (d) => {
    expect(isValidISODate(d)).toBe(false);
  });
});

describe("month helpers", () => {
  it("monthKey / start / end", () => {
    expect(monthKey("2026-12-15")).toBe("2026-12");
    expect(monthStartIST("2026-12-15")).toBe("2026-12-01");
    expect(monthEndIST("2026-12-15")).toBe("2026-12-31");
    expect(monthEndIST("2026-02-10")).toBe("2026-02-28");
    expect(monthEndIST("2024-02-10")).toBe("2024-02-29");
  });

  it("addMonthsIST clamps to the target month length", () => {
    expect(addMonthsIST("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsIST("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonthsIST("2026-03-31", -1)).toBe("2026-02-28");
    expect(addMonthsIST("2026-05-31", 0)).toBe("2026-05-31");
  });

  it("billingMonthStart validates YYYY-MM keys", () => {
    expect(billingMonthStart("2026-12")).toBe("2026-12-01");
    expect(() => billingMonthStart("2026-13")).toThrow();
    expect(() => billingMonthStart("2026-1")).toThrow();
  });
});

describe("dueDateForMonth", () => {
  it("accepts due days 1–28", () => {
    expect(dueDateForMonth(2026, 12, 1)).toBe("2026-12-01");
    expect(dueDateForMonth(2026, 12, 28)).toBe("2026-12-28");
    expect(dueDateForMonth(2026, 2, 5)).toBe("2026-02-05");
  });

  it("rejects due days outside 1–28", () => {
    expect(() => dueDateForMonth(2026, 12, 0)).toThrow();
    expect(() => dueDateForMonth(2026, 12, 29)).toThrow();
    expect(() => dueDateForMonth(2026, 12, 31)).toThrow();
    expect(() => dueDateForMonth(2026, 13, 5)).toThrow();
  });
});

describe("isFutureDateIST", () => {
  const now = new Date("2026-12-01T10:00:00Z"); // 15:30 IST, 1 Dec 2026
  it("today is not future", () => {
    expect(isFutureDateIST("2026-12-01", now)).toBe(false);
  });
  it("past dates are not future", () => {
    expect(isFutureDateIST("2026-11-30", now)).toBe(false);
  });
  it("tomorrow is future", () => {
    expect(isFutureDateIST("2026-12-02", now)).toBe(true);
  });
  it("rejects invalid dates", () => {
    expect(() => isFutureDateIST("2026-02-30", now)).toThrow();
  });
});
