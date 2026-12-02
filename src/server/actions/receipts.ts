/**
 * Receipt server actions (Phase 7, ARCHITECTURE §6.4, §10).
 *
 * Flow: createReceiptUpload (validate + store bytes) then
 * completeReceiptUpload (record metadata through the SQL function).
 * Here they run as one action: the file is validated with
 * src/domains/receipts (magic bytes, MIME allowlist, size, dimensions,
 * sanitized filename), stored in the private bucket / local shim, and
 * only then is the metadata row created. A failed upload leaves no
 * attachment row; a failed metadata insert leaves an orphaned object
 * at worst, never a dangling reference.
 *
 * OCR is Phase 9 — nothing here extracts or suggests anything.
 */
"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createClient as createSupabaseServerClient } from "@/lib/supabase/server";
import { validateReceiptFile } from "@/domains/receipts";
import { requireSessionUser } from "@/server/auth/session";
import {
  callRpc,
  getActiveHousehold,
  getAttachment,
  getExpenseDetail,
} from "@/server/data";
import { getBackendMode } from "@/server/mode";
import { writeLocalReceipt } from "@/server/receipts/local-store";

export type ReceiptActionResult =
  | { ok: true; attachmentId?: string; url?: string }
  | { ok: false; error: string };

function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  return message.replace(/^.*?:\s*/, "").slice(0, 300) || "Something went wrong.";
}

export async function uploadReceiptAction(
  expenseId: string,
  _prev: ReceiptActionResult | null,
  formData: FormData,
): Promise<ReceiptActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const detail = await getExpenseDetail(household.householdId, expenseId);
  if (!detail) return { ok: false, error: "Expense not found." };
  if (detail.expense.deletedAt) {
    return { ok: false, error: "Cannot attach a receipt to a deleted expense." };
  }
  const file = formData.get("file");
  if (!(file instanceof File)) return { ok: false, error: "Choose a receipt image." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const validation = validateReceiptFile(bytes, file.type, file.name);
  if (!validation.ok || !validation.mime || !validation.safeName) {
    return { ok: false, error: validation.error ?? "Invalid receipt file." };
  }
  const mode = getBackendMode();
  const filename = `${randomUUID()}-${validation.safeName}`;
  try {
    let storagePath: string;
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      storagePath = `${household.householdId}/${expenseId}/${filename}`;
      const { error } = await supabase.storage
        .from("receipts")
        .upload(storagePath, bytes, { contentType: validation.mime, upsert: false });
      if (error) throw new Error(error.message);
    } else if (mode === "local") {
      storagePath = await writeLocalReceipt(
        household.householdId,
        expenseId,
        filename,
        bytes,
      );
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
    const attachmentId = await callRpc<string>(user.id, "create_expense_attachment", {
      p_expense_id: expenseId,
      p_storage_path: storagePath,
      p_original_filename: validation.safeName,
      p_mime_type: validation.mime,
      p_size_bytes: bytes.length,
    });
    revalidatePath(`/expenses/${expenseId}`);
    return { ok: true, attachmentId: String(attachmentId) };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

export async function deleteReceiptAction(attachmentId: string): Promise<ReceiptActionResult> {
  const user = await requireSessionUser();
  try {
    await callRpc(user.id, "delete_expense_attachment", { p_attachment_id: attachmentId });
    revalidatePath("/expenses");
    return { ok: true, attachmentId };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

/**
 * Short-lived access to a receipt. Supabase mode: a 60-second signed
 * URL from the private bucket. Local mode: the /api/receipts/[id]
 * route, which re-checks auth + household membership per request.
 */
export async function getReceiptUrlAction(attachmentId: string): Promise<ReceiptActionResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const attachment = await getAttachment(attachmentId);
  if (!attachment || attachment.householdId !== household.householdId || attachment.deletedAt) {
    return { ok: false, error: "Receipt not found." };
  }
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.storage
      .from("receipts")
      .createSignedUrl(attachment.storagePath, 60);
    if (error || !data?.signedUrl) {
      return { ok: false, error: "Could not open the receipt." };
    }
    return { ok: true, url: data.signedUrl };
  }
  if (mode === "local") {
    return { ok: true, url: `/api/receipts/${attachmentId}` };
  }
  return { ok: false, error: "No backend configured (see README)." };
}
