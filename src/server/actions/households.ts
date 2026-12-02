/**
 * Household + membership + profile + participant-group server actions
 * (ARCHITECTURE §6.1; PRD §5.2, §5.9).
 *
 * Financial/membership writes go through the Phase 3 SQL functions
 * (create_household / join_household / regenerate_invite /
 * leave_household) via callRpc — never direct table writes. Profile
 * and group edits are direct RLS-protected writes, which the grants
 * explicitly allow for those configuration tables.
 */
"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient as createSupabaseServerClient } from "@/lib/supabase/server";
import { todayIST } from "@/lib/dates";
import {
  groupSchema,
  householdNameSchema,
  joinCodeSchema,
  profileSchema,
} from "@/lib/validation";
import { requireSessionUser } from "@/server/auth/session";
import { callRpc, getActiveHousehold, getHouseholdData } from "@/server/data";
import { localQuery } from "@/server/db/local";
import { getBackendMode } from "@/server/mode";

export type ActionResult =
  | { ok: true; data?: unknown }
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
  // SQL functions raise plain messages; surface them, minus any prefix.
  return message.replace(/^.*?:\s*/, "").slice(0, 300) || "Something went wrong.";
}

/** Create a household — returns the raw invite code (shown once). */
export async function createHouseholdAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireSessionUser();
  const parsed = householdNameSchema.safeParse({ name: formData.get("name") });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  let inviteCode: string;
  try {
    const rows = await callRpc<Array<{ out_household_id: string; out_invite_code: string }>>(
      user.id,
      "create_household",
      { p_name: parsed.data.name },
    );
    const row = Array.isArray(rows) ? rows[0] : (rows as unknown as { out_household_id: string; out_invite_code: string });
    if (!row?.out_invite_code) throw new Error("Household creation returned no invite code.");
    inviteCode = row.out_invite_code;
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
  // Navigate server-side, OUTSIDE the try/catch: redirect() works by
  // throwing a NEXT_REDIRECT error, which a catch here would swallow
  // (and the form would show a literal "NEXT_REDIRECT" error).
  // Server-side navigation also avoids the race with the onboarding
  // page's own redirect to /home once a household exists.
  redirect(
    `/onboarding/created?code=${encodeURIComponent(inviteCode)}&name=${encodeURIComponent(parsed.data.name)}`,
  );
}

/** Fresh household snapshot for the Add Expense sheet (see AppShell). */
export async function getHouseholdSnapshotAction(): Promise<ActionResult> {
  const user = await requireSessionUser();
  const data = await getHouseholdData(user.id);
  if (!data) return { ok: false, error: "No active household." };
  return { ok: true, data };
}
export async function joinHouseholdAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireSessionUser();
  const parsed = joinCodeSchema.safeParse({ code: formData.get("code") });
  if (!parsed.success) {
    return { ok: false, error: "That code didn't work", fieldErrors: fieldErrors(parsed.error) };
  }
  try {
    await callRpc(user.id, "join_household", { p_code: parsed.data.code });
    revalidatePath("/");
    return { ok: true };
  } catch {
    // Deliberately generic: unknown / expired / revoked / full /
    // already-in-a-household all read the same (PRD E11).
    return { ok: false, error: "That code didn't work" };
  }
}

/** Regenerate the invite code — the old code stops working. The raw
 * code is returned once; only its hash is stored, so the current code
 * can never be displayed again later (DATA_MODEL §4.4). */
export async function regenerateInviteAction(): Promise<ActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  try {
    const code = await callRpc<string>(user.id, "regenerate_invite", {
      p_household_id: household.householdId,
    });
    revalidatePath("/settings");
    return { ok: true, data: { inviteCode: code } };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

/** Leave the household. History and outstanding balances are preserved. */
export async function leaveHouseholdAction(): Promise<void> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) redirect("/onboarding");
  try {
    await callRpc(user.id, "leave_household", {
      p_household_id: household.householdId,
      p_effective_date: todayIST(),
    });
  } catch (e) {
    // Surface the failure on the settings page instead of redirecting.
    throw new Error(friendlyError(e));
  }
  revalidatePath("/");
  redirect("/onboarding");
}

export async function updateProfileAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireSessionUser();
  const parsed = profileSchema.safeParse({
    displayName: formData.get("displayName"),
    upiId: formData.get("upiId"),
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const { displayName, upiId } = parsed.data;
  const mode = getBackendMode();
  try {
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase
        .from("profiles")
        .update({ display_name: displayName, upi_id: upiId === "" ? null : upiId })
        .eq("id", user.id);
      if (error) throw new Error(error.message);
    } else if (mode === "local") {
      await localQuery(
        `update public.profiles set display_name = $2, upi_id = $3 where id = $1`,
        [user.id, displayName, upiId === "" ? null : upiId],
      );
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    revalidatePath("/settings");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

/** Save the current participant selection as a reusable group. */
export async function saveGroupAction(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const memberIds = formData.getAll("memberIds").map(String);
  const parsed = groupSchema.safeParse({ name: formData.get("name"), memberIds });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const mode = getBackendMode();
  try {
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      const { data, error } = await supabase
        .from("participant_groups")
        .insert({
          household_id: household.householdId,
          name: parsed.data.name,
          created_by: user.id,
        })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      const groupId = (data as unknown as { id: string }).id;
      const { error: membersError } = await supabase
        .from("participant_group_members")
        .insert(
          parsed.data.memberIds.map((memberId) => ({
            participant_group_id: groupId,
            household_id: household.householdId,
            household_member_id: memberId,
          })),
        );
      if (membersError) throw new Error(membersError.message);
    } else if (mode === "local") {
      const groups = await localQuery<{ id: string }>(
        `insert into public.participant_groups (household_id, name, created_by)
         values ($1, $2, $3) returning id`,
        [household.householdId, parsed.data.name, user.id],
      );
      const groupId = groups[0].id;
      for (const memberId of parsed.data.memberIds) {
        await localQuery(
          `insert into public.participant_group_members
             (participant_group_id, household_id, household_member_id)
           values ($1, $2, $3)`,
          [groupId, household.householdId, memberId],
        );
      }
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    revalidatePath("/expenses");
    revalidatePath("/settings");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

export async function deleteGroupAction(groupId: string): Promise<ActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const mode = getBackendMode();
  try {
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase
        .from("participant_groups")
        .delete()
        .eq("id", groupId)
        .eq("household_id", household.householdId);
      if (error) throw new Error(error.message);
    } else if (mode === "local") {
      await localQuery(
        `delete from public.participant_groups where id = $1 and household_id = $2`,
        [groupId, household.householdId],
      );
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    revalidatePath("/settings");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}
