/**
 * Expense server actions (ARCHITECTURE §6.2; PRD §5.4).
 *
 * Every write goes through a Phase 3 transactional SQL function via
 * callRpc — the server recomputes shares with allocateShares (via
 * the SQL allocate_shares inside the function) and the client never
 * supplies final shares. Zod validates the form payload first.
 *
 * Version conflicts: update/soft-delete pass the expected version;
 * the SQL function raises "Version conflict …". The action returns
 * { conflict: true, … } so the UI can show who changed the record
 * and when, with Reload / explicit Overwrite.
 */
"use server";

import { revalidatePath } from "next/cache";
import { expenseSchema } from "@/lib/validation";
import { requireSessionUser } from "@/server/auth/session";
import {
  callRpc,
  getActiveHousehold,
  getExpenseDetail,
} from "@/server/data";

export type ExpenseActionResult =
  | { ok: true; expenseId?: string }
  | {
      ok: false;
      error: string;
      fieldErrors?: Record<string, string>;
      conflict?: {
        currentVersion: number;
        updatedBy: string;
        updatedAt: string;
      };
    };

function fieldErrors(e: unknown): Record<string, string> {
  if (e && typeof e === "object" && "flatten" in e) {
    const flat = (e as { flatten: () => { fieldErrors: Record<string, string[]> } }).flatten();
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(flat.fieldErrors)) {
      if (v?.[0]) out[k] = v[0];
    }
    return out;
  }
  return {};
}

function isVersionConflict(error: unknown): boolean {
  return error instanceof Error && /version conflict/i.test(error.message);
}

async function conflictInfo(
  householdId: string,
  expenseId: string,
): Promise<{ currentVersion: number; updatedBy: string; updatedAt: string } | null> {
  const detail = await getExpenseDetail(householdId, expenseId);
  if (!detail) return null;
  return {
    currentVersion: detail.expense.version,
    updatedBy: detail.expense.updatedBy,
    updatedAt: detail.expense.updatedAt,
  };
}

interface ExpenseFormFields {
  amount: string;
  description: string;
  merchant: string;
  categoryId: string;
  expenseDate: string;
  paidByMemberId: string;
  splitMethod: string;
  participantGroupId: string | null;
  participantsJson: string;
}

function parseExpenseForm(formData: FormData): ExpenseFormFields {
  let participants: unknown = [];
  try {
    participants = JSON.parse(String(formData.get("participants") ?? "[]"));
  } catch {
    participants = [];
  }
  return {
    amount: String(formData.get("amount") ?? ""),
    description: String(formData.get("description") ?? ""),
    merchant: String(formData.get("merchant") ?? ""),
    categoryId: String(formData.get("categoryId") ?? ""),
    expenseDate: String(formData.get("expenseDate") ?? ""),
    paidByMemberId: String(formData.get("paidByMemberId") ?? ""),
    splitMethod: String(formData.get("splitMethod") ?? ""),
    participantGroupId: formData.get("participantGroupId")
      ? String(formData.get("participantGroupId"))
      : null,
    participantsJson: JSON.stringify(participants),
  };
}

function rpcArgs(
  householdId: string,
  parsed: ReturnType<typeof expenseSchema.parse>,
  participantGroupId: string | null,
): Record<string, unknown> {
  return {
    p_household_id: householdId,
    p_description: parsed.description,
    p_merchant_name: parsed.merchant === "" ? null : parsed.merchant,
    p_amount_paise: parsed.amount,
    p_expense_date: parsed.expenseDate,
    p_paid_by_member_id: parsed.paidByMemberId,
    p_category_id: parsed.categoryId,
    p_split_method: parsed.splitMethod,
    p_participants: parsed.participants.map((p) => ({
      member_id: p.memberId,
      allocation_order: p.allocationOrder,
      input_value: p.inputValue ?? null,
    })),
    p_split_input:
      parsed.splitMethod === "custom_amounts" || parsed.splitMethod === "percentages"
        ? { method: parsed.splitMethod }
        : null,
    p_participant_group_id: participantGroupId,
  };
}

export async function createExpenseAction(
  _prev: ExpenseActionResult | null,
  formData: FormData,
): Promise<ExpenseActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const fields = parseExpenseForm(formData);
  const parsed = expenseSchema.safeParse({
    amount: fields.amount,
    description: fields.description,
    merchant: fields.merchant,
    categoryId: fields.categoryId,
    expenseDate: fields.expenseDate,
    paidByMemberId: fields.paidByMemberId,
    splitMethod: fields.splitMethod,
    participants: JSON.parse(fields.participantsJson),
    participantGroupId: fields.participantGroupId,
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  try {
    const expenseId = await callRpc<string>(
      user.id,
      "create_expense",
      rpcArgs(household.householdId, parsed.data, fields.participantGroupId),
    );
    revalidatePath("/home");
    revalidatePath("/expenses");
    return { ok: true, expenseId: String(expenseId) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not save the expense." };
  }
}

export async function updateExpenseAction(
  expenseId: string,
  expectedVersion: number,
  _prev: ExpenseActionResult | null,
  formData: FormData,
): Promise<ExpenseActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const fields = parseExpenseForm(formData);
  const parsed = expenseSchema.safeParse({
    amount: fields.amount,
    description: fields.description,
    merchant: fields.merchant,
    categoryId: fields.categoryId,
    expenseDate: fields.expenseDate,
    paidByMemberId: fields.paidByMemberId,
    splitMethod: fields.splitMethod,
    participants: JSON.parse(fields.participantsJson),
    participantGroupId: fields.participantGroupId,
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  try {
    await callRpc(user.id, "update_expense", {
      p_expense_id: expenseId,
      p_expected_version: expectedVersion,
      ...rpcArgs(household.householdId, parsed.data, fields.participantGroupId),
    });
    revalidatePath("/home");
    revalidatePath("/expenses");
    return { ok: true, expenseId };
  } catch (e) {
    if (isVersionConflict(e)) {
      const info = await conflictInfo(household.householdId, expenseId);
      return {
        ok: false,
        error: "This expense was changed by another member since you opened it.",
        conflict: info ?? { currentVersion: expectedVersion + 1, updatedBy: "another member", updatedAt: "" },
      };
    }
    return { ok: false, error: e instanceof Error ? e.message : "Could not save the expense." };
  }
}

export async function deleteExpenseAction(
  expenseId: string,
  expectedVersion: number,
): Promise<ExpenseActionResult> {
  const user = await requireSessionUser();
  try {
    await callRpc(user.id, "soft_delete_expense", {
      p_expense_id: expenseId,
      p_expected_version: expectedVersion,
    });
    revalidatePath("/home");
    revalidatePath("/expenses");
    return { ok: true, expenseId };
  } catch (e) {
    if (isVersionConflict(e)) {
      const household = await getActiveHousehold(user.id);
      const info = household
        ? await conflictInfo(household.householdId, expenseId)
        : null;
      return {
        ok: false,
        error: "This expense was changed by another member.",
        conflict: info ?? { currentVersion: expectedVersion + 1, updatedBy: "another member", updatedAt: "" },
      };
    }
    return { ok: false, error: e instanceof Error ? e.message : "Could not delete the expense." };
  }
}

export async function restoreExpenseAction(
  expenseId: string,
): Promise<ExpenseActionResult> {
  const user = await requireSessionUser();
  try {
    await callRpc(user.id, "restore_expense", { p_expense_id: expenseId });
    revalidatePath("/home");
    revalidatePath("/expenses");
    return { ok: true, expenseId };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not restore the expense." };
  }
}
