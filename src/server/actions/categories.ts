/**
 * Category + budget server actions (Phase 8, PRD §5.9, §5.3/§5.7).
 *
 * Categories and budgets are configuration tables: direct
 * RLS-protected writes, like participant groups. Archiving a category
 * is blocked while an active recurring template uses it — the error
 * names the template (PRD §5.9).
 */
"use server";

import { revalidatePath } from "next/cache";
import { createClient as createSupabaseServerClient } from "@/lib/supabase/server";
import { budgetSchema, categorySchema } from "@/lib/validation";
import { requireSessionUser } from "@/server/auth/session";
import { getActiveHousehold, getCategoriesAll } from "@/server/data";
import { localQuery } from "@/server/db/local";
import { getBackendMode } from "@/server/mode";
import { templatesUsingCategory } from "@/server/actions/recurring";

export type ConfigActionResult =
  | { ok: true; categoryId?: string }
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

export async function createCategoryAction(
  _prev: ConfigActionResult | null,
  formData: FormData,
): Promise<ConfigActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const parsed = categorySchema.safeParse({
    name: formData.get("name"),
    icon: formData.get("icon") ?? "",
    color: formData.get("color") ?? "",
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const mode = getBackendMode();
  try {
    // Case-insensitive uniqueness among active categories (DATA_MODEL §4.5).
    const existing = await getCategoriesAll(household.householdId);
    if (
      existing.some(
        (c) => !c.archivedAt && c.name.toLowerCase() === parsed.data.name.toLowerCase(),
      )
    ) {
      return { ok: false, error: `A category named “${parsed.data.name}” already exists.` };
    }
    const sortOrder = Math.max(0, ...existing.map((c) => c.sortOrder)) + 1;
    let categoryId: string;
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      const { data, error } = await supabase
        .from("categories")
        .insert({
          household_id: household.householdId,
          name: parsed.data.name,
          icon: parsed.data.icon || null,
          color: parsed.data.color || null,
          sort_order: sortOrder,
          created_by: user.id,
        })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      categoryId = (data as unknown as { id: string }).id;
    } else if (mode === "local") {
      const rows = await localQuery<{ id: string }>(
        `insert into public.categories
           (household_id, name, icon, color, sort_order, created_by)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [
          household.householdId,
          parsed.data.name,
          parsed.data.icon || null,
          parsed.data.color || null,
          sortOrder,
          user.id,
        ],
      );
      categoryId = rows[0].id;
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    revalidatePath("/settings");
    revalidatePath("/expenses");
    return { ok: true, categoryId };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

export async function renameCategoryAction(
  categoryId: string,
  _prev: ConfigActionResult | null,
  formData: FormData,
): Promise<ConfigActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const parsed = categorySchema.safeParse({
    name: formData.get("name"),
    icon: formData.get("icon") ?? "",
    color: formData.get("color") ?? "",
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const mode = getBackendMode();
  try {
    const existing = await getCategoriesAll(household.householdId);
    if (
      existing.some(
        (c) =>
          c.id !== categoryId &&
          !c.archivedAt &&
          c.name.toLowerCase() === parsed.data.name.toLowerCase(),
      )
    ) {
      return { ok: false, error: `A category named “${parsed.data.name}” already exists.` };
    }
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase
        .from("categories")
        .update({ name: parsed.data.name })
        .eq("id", categoryId)
        .eq("household_id", household.householdId);
      if (error) throw new Error(error.message);
    } else if (mode === "local") {
      await localQuery(
        `update public.categories set name = $2 where id = $1 and household_id = $3`,
        [categoryId, parsed.data.name, household.householdId],
      );
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    revalidatePath("/settings");
    return { ok: true, categoryId };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

/** Archive (or unarchive) a category. Archived categories stay on old records. */
export async function archiveCategoryAction(
  categoryId: string,
  archive: boolean,
): Promise<ConfigActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  if (archive) {
    const users = await templatesUsingCategory(categoryId);
    if (users.length > 0) {
      return {
        ok: false,
        error: `Cannot archive: the active recurring bill “${users[0]}” uses this category. Reassign that bill first.`,
      };
    }
  }
  const mode = getBackendMode();
  try {
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase
        .from("categories")
        .update({ archived_at: archive ? new Date().toISOString() : null })
        .eq("id", categoryId)
        .eq("household_id", household.householdId);
      if (error) throw new Error(error.message);
    } else if (mode === "local") {
      await localQuery(
        `update public.categories set archived_at = $2 where id = $1 and household_id = $3`,
        [categoryId, archive ? new Date().toISOString() : null, household.householdId],
      );
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    revalidatePath("/settings");
    return { ok: true, categoryId };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

/** Drag-to-reorder: the client sends the full ordered id list. */
export async function reorderCategoriesAction(
  orderedIds: string[],
): Promise<ConfigActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const mode = getBackendMode();
  try {
    for (let i = 0; i < orderedIds.length; i += 1) {
      const id = orderedIds[i];
      if (mode === "supabase") {
        const supabase = await createSupabaseServerClient();
        const { error } = await supabase
          .from("categories")
          .update({ sort_order: i + 1 })
          .eq("id", id)
          .eq("household_id", household.householdId);
        if (error) throw new Error(error.message);
      } else if (mode === "local") {
        await localQuery(
          `update public.categories set sort_order = $2 where id = $1 and household_id = $3`,
          [id, i + 1, household.householdId],
        );
      } else {
        return { ok: false, error: "No backend configured (see README)." };
      }
    }
    revalidatePath("/settings");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

/** Set (or clear, via cap 0) a category's monthly budget cap. */
export async function upsertBudgetAction(
  _prev: ConfigActionResult | null,
  formData: FormData,
): Promise<ConfigActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const parsed = budgetSchema.safeParse({
    categoryId: formData.get("categoryId"),
    month: formData.get("month"),
    cap: formData.get("cap"),
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const mode = getBackendMode();
  try {
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase.from("budgets").upsert(
        {
          household_id: household.householdId,
          category_id: parsed.data.categoryId,
          month: parsed.data.month,
          cap_paise: parsed.data.cap,
          created_by: user.id,
        },
        { onConflict: "household_id,category_id,month" },
      );
      if (error) throw new Error(error.message);
    } else if (mode === "local") {
      await localQuery(
        `insert into public.budgets (household_id, category_id, month, cap_paise, created_by)
         values ($1, $2, $3, $4, $5)
         on conflict (household_id, category_id, month)
         do update set cap_paise = excluded.cap_paise`,
        [
          household.householdId,
          parsed.data.categoryId,
          parsed.data.month,
          parsed.data.cap,
          user.id,
        ],
      );
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    revalidatePath("/settings");
    revalidatePath("/home");
    revalidatePath("/reports");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}
