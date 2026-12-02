/**
 * Recurring bill server actions (Phase 8, ARCHITECTURE §6.5).
 *
 * Templates are configuration: direct RLS-protected writes (the
 * grants explicitly allow them), like participant groups. Draft
 * generation / confirmation / skip / restore / per-instance edits go
 * through the transactional SQL functions via callRpc — confirmation
 * is row-locked and idempotent ("Already confirmed" on a second
 * confirm, exactly one expense).
 */
"use server";

import { revalidatePath } from "next/cache";
import { createClient as createSupabaseServerClient } from "@/lib/supabase/server";
import {
  recurringInstanceSchema,
  recurringTemplateSchema,
} from "@/lib/validation";
import { requireSessionUser } from "@/server/auth/session";
import { callRpc, getActiveHousehold, listTemplates } from "@/server/data";
import { localQuery } from "@/server/db/local";
import { getBackendMode } from "@/server/mode";

export type RecurringActionResult =
  | { ok: true; templateId?: string; expenseId?: string; created?: number }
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

function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  return message.replace(/^.*?:\s*/, "").slice(0, 300) || "Something went wrong.";
}

function parseParticipants(formData: FormData): unknown {
  try {
    return JSON.parse(String(formData.get("participants") ?? "[]"));
  } catch {
    return [];
  }
}

interface TemplateMemberWrite {
  memberId: string;
  allocationOrder: number;
  inputValue?: number;
}

async function insertTemplateMembers(
  householdId: string,
  templateId: string,
  members: TemplateMemberWrite[],
): Promise<void> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.from("recurring_bill_template_members").insert(
      members.map((m) => ({
        template_id: templateId,
        household_id: householdId,
        household_member_id: m.memberId,
        allocation_order: m.allocationOrder,
        input_value: m.inputValue ?? null,
      })),
    );
    if (error) throw new Error(error.message);
  } else if (mode === "local") {
    for (const m of members) {
      await localQuery(
        `insert into public.recurring_bill_template_members
           (template_id, household_id, household_member_id, allocation_order, input_value)
         values ($1, $2, $3, $4, $5)`,
        [templateId, householdId, m.memberId, m.allocationOrder, m.inputValue ?? null],
      );
    }
  } else {
    throw new Error("No backend configured (see README).");
  }
}

export async function createTemplateAction(
  _prev: RecurringActionResult | null,
  formData: FormData,
): Promise<RecurringActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const parsed = recurringTemplateSchema.safeParse({
    name: formData.get("name"),
    amount: formData.get("amount"),
    categoryId: formData.get("categoryId"),
    dueDay: Number(formData.get("dueDay")),
    splitMethod: formData.get("splitMethod"),
    participants: parseParticipants(formData),
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const mode = getBackendMode();
  try {
    let templateId: string;
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      const { data, error } = await supabase
        .from("recurring_bill_templates")
        .insert({
          household_id: household.householdId,
          name: parsed.data.name,
          amount_paise: parsed.data.amount,
          category_id: parsed.data.categoryId,
          due_day: parsed.data.dueDay,
          split_method: parsed.data.splitMethod,
          created_by: user.id,
        })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      templateId = (data as unknown as { id: string }).id;
    } else if (mode === "local") {
      const rows = await localQuery<{ id: string }>(
        `insert into public.recurring_bill_templates
           (household_id, name, amount_paise, category_id, due_day, split_method, created_by)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [
          household.householdId,
          parsed.data.name,
          parsed.data.amount,
          parsed.data.categoryId,
          parsed.data.dueDay,
          parsed.data.splitMethod,
          user.id,
        ],
      );
      templateId = rows[0].id;
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    await insertTemplateMembers(household.householdId, templateId, parsed.data.participants);
    revalidatePath("/bills");
    revalidatePath("/home");
    return { ok: true, templateId };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

export async function updateTemplateAction(
  templateId: string,
  _prev: RecurringActionResult | null,
  formData: FormData,
): Promise<RecurringActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const parsed = recurringTemplateSchema.safeParse({
    name: formData.get("name"),
    amount: formData.get("amount"),
    categoryId: formData.get("categoryId"),
    dueDay: Number(formData.get("dueDay")),
    splitMethod: formData.get("splitMethod"),
    participants: parseParticipants(formData),
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const mode = getBackendMode();
  try {
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase
        .from("recurring_bill_templates")
        .update({
          name: parsed.data.name,
          amount_paise: parsed.data.amount,
          category_id: parsed.data.categoryId,
          due_day: parsed.data.dueDay,
          split_method: parsed.data.splitMethod,
        })
        .eq("id", templateId)
        .eq("household_id", household.householdId);
      if (error) throw new Error(error.message);
      const { error: delError } = await supabase
        .from("recurring_bill_template_members")
        .delete()
        .eq("template_id", templateId);
      if (delError) throw new Error(delError.message);
    } else if (mode === "local") {
      await localQuery(
        `update public.recurring_bill_templates
            set name = $2, amount_paise = $3, category_id = $4, due_day = $5, split_method = $6
          where id = $1 and household_id = $7`,
        [
          templateId,
          parsed.data.name,
          parsed.data.amount,
          parsed.data.categoryId,
          parsed.data.dueDay,
          parsed.data.splitMethod,
          household.householdId,
        ],
      );
      await localQuery(
        `delete from public.recurring_bill_template_members where template_id = $1`,
        [templateId],
      );
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    await insertTemplateMembers(household.householdId, templateId, parsed.data.participants);
    revalidatePath("/bills");
    return { ok: true, templateId };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

/** Deactivate a template: stops future drafts, never changes existing instances/expenses. */
export async function toggleTemplateAction(
  templateId: string,
  active: boolean,
): Promise<RecurringActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const mode = getBackendMode();
  try {
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase
        .from("recurring_bill_templates")
        .update({ active })
        .eq("id", templateId)
        .eq("household_id", household.householdId);
      if (error) throw new Error(error.message);
    } else if (mode === "local") {
      await localQuery(
        `update public.recurring_bill_templates set active = $2 where id = $1 and household_id = $3`,
        [templateId, active, household.householdId],
      );
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    revalidatePath("/bills");
    return { ok: true, templateId };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

export async function generateDraftsAction(monthStart: string): Promise<RecurringActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  try {
    const created = await callRpc<number>(user.id, "generate_recurring_drafts", {
      p_household_id: household.householdId,
      p_billing_month: monthStart,
    });
    revalidatePath("/bills");
    revalidatePath("/home");
    return { ok: true, created: Number(created ?? 0) };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

export async function confirmInstanceAction(
  instanceId: string,
  payerMemberId: string,
  amountPaise?: number,
): Promise<RecurringActionResult> {
  const user = await requireSessionUser();
  try {
    const expenseId = await callRpc<string>(user.id, "confirm_recurring_instance", {
      p_instance_id: instanceId,
      p_payer_member_id: payerMemberId,
      p_amount_paise: amountPaise ?? null,
      p_expense_date: null,
    });
    revalidatePath("/bills");
    revalidatePath("/home");
    revalidatePath("/expenses");
    return { ok: true, expenseId: String(expenseId) };
  } catch (e) {
    // "Already confirmed." is the safe idempotent outcome, not a crash.
    return { ok: false, error: friendlyError(e) };
  }
}

export async function skipInstanceAction(instanceId: string): Promise<RecurringActionResult> {
  const user = await requireSessionUser();
  try {
    await callRpc(user.id, "skip_recurring_instance", { p_instance_id: instanceId });
    revalidatePath("/bills");
    revalidatePath("/home");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

export async function restoreInstanceAction(instanceId: string): Promise<RecurringActionResult> {
  const user = await requireSessionUser();
  try {
    await callRpc(user.id, "restore_recurring_instance", { p_instance_id: instanceId });
    revalidatePath("/bills");
    revalidatePath("/home");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

/** Edit a draft instance's amount and/or participants; the template is untouched. */
export async function updateInstanceAction(
  instanceId: string,
  _prev: RecurringActionResult | null,
  formData: FormData,
): Promise<RecurringActionResult> {
  const user = await requireSessionUser();
  const parsed = recurringInstanceSchema.safeParse({
    amount: formData.get("amount"),
    splitMethod: formData.get("splitMethod"),
    participants: parseParticipants(formData),
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  try {
    await callRpc(user.id, "update_recurring_instance", {
      p_instance_id: instanceId,
      p_amount_paise: parsed.data.amount,
      p_participants: parsed.data.participants.map((p) => ({
        member_id: p.memberId,
        allocation_order: p.allocationOrder,
        input_value: p.inputValue ?? null,
      })),
    });
    revalidatePath("/bills");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

/** Which active templates use a category — for the archive guard. */
export async function templatesUsingCategory(categoryId: string): Promise<string[]> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return [];
  const templates = await listTemplates(household.householdId);
  return templates
    .filter((t) => t.active && t.categoryId === categoryId)
    .map((t) => t.name);
}
