/**
 * Settlement server actions (Phase 6, ARCHITECTURE §6.3, PRD §5.6).
 *
 * Every write goes through a Phase 3 transactional SQL function via
 * callRpc — the server validates with Zod first, the function
 * re-validates counterparties, amount and date, and audits in the
 * same transaction. Opening a UPI link never touches these actions.
 */
"use server";

import { revalidatePath } from "next/cache";
import { settlementSchema } from "@/lib/validation";
import { requireSessionUser } from "@/server/auth/session";
import { callRpc, getActiveHousehold } from "@/server/data";

export type SettlementActionResult =
  | { ok: true; settlementId?: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string> };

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

export async function createSettlementAction(
  _prev: SettlementActionResult | null,
  formData: FormData,
): Promise<SettlementActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const parsed = settlementSchema.safeParse({
    amount: formData.get("amount"),
    payerMemberId: formData.get("payerMemberId"),
    payeeMemberId: formData.get("payeeMemberId"),
    settlementDate: formData.get("settlementDate"),
    note: formData.get("note") ?? "",
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  try {
    const settlementId = await callRpc<string>(user.id, "create_settlement", {
      p_household_id: household.householdId,
      p_payer_member_id: parsed.data.payerMemberId,
      p_payee_member_id: parsed.data.payeeMemberId,
      p_amount_paise: parsed.data.amount,
      p_settlement_date: parsed.data.settlementDate,
      p_note: parsed.data.note === "" ? null : parsed.data.note,
    });
    revalidatePath("/settle");
    revalidatePath("/home");
    revalidatePath("/reports");
    revalidatePath("/history");
    return { ok: true, settlementId: String(settlementId) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not record the settlement." };
  }
}

export async function deleteSettlementAction(
  settlementId: string,
  expectedVersion: number,
): Promise<SettlementActionResult> {
  const user = await requireSessionUser();
  try {
    await callRpc(user.id, "soft_delete_settlement", {
      p_settlement_id: settlementId,
      p_expected_version: expectedVersion,
    });
    revalidatePath("/settle");
    revalidatePath("/home");
    return { ok: true, settlementId };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not delete the settlement." };
  }
}

export async function restoreSettlementAction(
  settlementId: string,
): Promise<SettlementActionResult> {
  const user = await requireSessionUser();
  try {
    await callRpc(user.id, "restore_settlement", { p_settlement_id: settlementId });
    revalidatePath("/settle");
    revalidatePath("/home");
    return { ok: true, settlementId };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not restore the settlement." };
  }
}
