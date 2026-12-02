/**
 * GET /api/export?kind=expenses|shares|settlements — CSV export (PRD §5.7).
 *
 * Separate files, UTF-8 with BOM, RFC 4180 quoting, decimal rupees,
 * formula-injection prefixing (see src/domains/reports/csv.ts).
 * Authenticated + active-household only; the filename carries the
 * household name and the export date. `from`/`to` (YYYY-MM-DD) are
 * optional; default is all time.
 */
import { NextResponse } from "next/server";
import {
  buildExpensesCsv,
  buildSettlementsCsv,
  buildSharesCsv,
  type CsvExpenseRow,
  type CsvSettlementRow,
  type CsvShareRow,
} from "@/domains/reports/csv";
import { getSessionUser } from "@/server/auth/session";
import {
  getHouseholdData,
  listExpenses,
  listSettlements,
} from "@/server/data";
import { todayIST } from "@/lib/dates";


export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return new NextResponse("Not signed in.", { status: 401 });
  const household = await getHouseholdData(user.id);
  if (!household) return new NextResponse("No active household.", { status: 403 });
  const url = new URL(req.url);
  const kind = url.searchParams.get("kind");
  if (kind !== "expenses" && kind !== "shares" && kind !== "settlements") {
    return new NextResponse("kind must be expenses, shares or settlements.", { status: 400 });
  }
  const from = url.searchParams.get("from") ?? undefined;
  const to = url.searchParams.get("to") ?? undefined;
  const inRange = (date: string) =>
    (!from || date >= from) && (!to || date <= to);

  const memberName = (id: string) =>
    household.members.find((m) => m.id === id)?.displayName ?? "Member";
  // Audit/creator names resolve through members where possible; the
  // creator id is a user id, not a member id, so fall back to the id.
  const creatorName = (userId: string) =>
    household.members.find((m) => m.userId === userId)?.displayName ?? userId;

  const [expenses, settlements] = await Promise.all([
    listExpenses(household.householdId, { includeDeleted: true }),
    listSettlements(household.householdId, { includeDeleted: true }),
  ]);

  const slug = household.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "household";
  const stamp = todayIST();
  let csv: string;
  let filename: string;
  if (kind === "expenses") {
    const rows: CsvExpenseRow[] = expenses
      .filter((e) => inRange(e.expenseDate))
      .map((e) => ({
        id: e.id,
        date: e.expenseDate,
        description: e.description,
        merchant: e.merchantName,
        category: e.categoryName,
        payerName: memberName(e.paidByMemberId),
        amountPaise: e.amountPaise,
        splitMethod: e.splitMethod,
        createdBy: creatorName(e.updatedBy),
        createdAt: e.createdAt,
        deleted: e.deletedAt !== null,
      }));
    csv = buildExpensesCsv(rows);
    filename = `${slug}-expenses-${stamp}.csv`;
  } else if (kind === "shares") {
    const rows: CsvShareRow[] = expenses
      .filter((e) => inRange(e.expenseDate))
      .flatMap((e) =>
        e.shares.map((s) => ({
          expenseId: e.id,
          expenseDate: e.expenseDate,
          memberName: memberName(s.memberId),
          sharePaise: s.sharePaise,
          allocationOrder: s.allocationOrder,
        })),
      );
    csv = buildSharesCsv(rows);
    filename = `${slug}-shares-${stamp}.csv`;
  } else {
    const rows: CsvSettlementRow[] = settlements
      .filter((s) => inRange(s.settlementDate))
      .map((s) => ({
        id: s.id,
        date: s.settlementDate,
        payerName: memberName(s.payerMemberId),
        payeeName: memberName(s.payeeMemberId),
        amountPaise: s.amountPaise,
        note: s.note,
        createdBy: creatorName(s.createdBy),
        createdAt: s.createdAt,
        deleted: s.deletedAt !== null,
      }));
    csv = buildSettlementsCsv(rows);
    filename = `${slug}-settlements-${stamp}.csv`;
  }
  return new NextResponse(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "private, no-store",
    },
  });
}
