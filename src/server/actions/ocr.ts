/**
 * Receipt OCR server actions (Phase 9, ARCHITECTURE §10).
 *
 * Flow: startReceiptScanAction validates + stores the receipt bytes,
 * creates a queued receipt_scan_jobs row, runs the local Tesseract
 * provider, normalises the text into editable suggestions, and
 * completes the job. The suggestions are returned to the Add Expense
 * sheet, which prefills its fields — nothing is created or changed
 * until the user confirms and saves the expense (PRD R13, E22).
 *
 * On success the scan job's storage_path is kept so the confirmed
 * expense can attach the same file via attachScanToExpenseAction
 * (existing create_expense_attachment, same path shape).
 *
 * Privacy: scanning runs on this server with Tesseract — receipt
 * images are never sent to a third party. Only the normalised
 * suggestions (merchant/amount/date/category + confidences) are stored
 * on the job row; raw OCR text is not persisted.
 */
"use server";

import { randomUUID } from "node:crypto";
import { createClient as createSupabaseServerClient } from "@/lib/supabase/server";
import { normalizeOcrText, type OcrSuggestions } from "@/domains/ocr";
import { validateReceiptFile } from "@/domains/receipts";
import { requireSessionUser } from "@/server/auth/session";
import { callRpc, getActiveHousehold } from "@/server/data";
import { getBackendMode } from "@/server/mode";
import { getOcrProvider, OcrError } from "@/server/ocr/tesseract";
import { readLocalReceipt, writeLocalScan } from "@/server/receipts/local-store";
import { todayIST } from "@/lib/dates";

export type ScanReceiptResult =
  | {
      ok: true;
      jobId: string;
      suggestions: OcrSuggestions;
      meanConfidence: number;
    }
  | { ok: false; error: string };

export type AttachScanResult = { ok: true; attachmentId: string } | { ok: false; error: string };

function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  return message.replace(/^.*?:\s*/, "").slice(0, 300) || "Something went wrong.";
}

interface ScanJobRow {
  id: string;
  household_id: string;
  status: string;
  storage_path: string | null;
  extracted_data: Record<string, unknown> | null;
}

/** Read a scan job row (local mode only; Supabase mode uses the client). */
async function getScanJobLocal(jobId: string): Promise<ScanJobRow | null> {
  const { localQuery } = await import("@/server/db/local");
  const rows = await localQuery<ScanJobRow>(
    `select id, household_id, status, storage_path, extracted_data
     from public.receipt_scan_jobs where id = $1`,
    [jobId],
  );
  return rows[0] ?? null;
}

async function getScanJob(jobId: string): Promise<ScanJobRow | null> {
  if (getBackendMode() === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data } = await supabase
      .from("receipt_scan_jobs")
      .select("id, household_id, status, storage_path, extracted_data")
      .eq("id", jobId)
      .maybeSingle();
    return (data as ScanJobRow | null) ?? null;
  }
  return getScanJobLocal(jobId);
}

/**
 * Scan a receipt picked in the Add Expense sheet. Returns editable
 * suggestions; the sheet prefills amount / merchant / date / category
 * from them. The file is stored immediately so a confirmed expense can
 * attach it without re-uploading.
 */
export async function startReceiptScanAction(formData: FormData): Promise<ScanReceiptResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const file = formData.get("file");
  if (!(file instanceof File)) return { ok: false, error: "Choose a receipt image." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const validation = validateReceiptFile(bytes, file.type, file.name);
  if (!validation.ok || !validation.mime || !validation.safeName) {
    return { ok: false, error: validation.error ?? "Invalid receipt file." };
  }

  const mode = getBackendMode();
  const filename = `${randomUUID()}-${validation.safeName}`;
  let storagePath: string;
  try {
    if (mode === "supabase") {
      const supabase = await createSupabaseServerClient();
      storagePath = `${household.householdId}/scans/${filename}`;
      const { error } = await supabase.storage
        .from("receipts")
        .upload(storagePath, bytes, { contentType: validation.mime, upsert: false });
      if (error) throw new Error(error.message);
    } else if (mode === "local") {
      storagePath = await writeLocalScan(household.householdId, filename, bytes);
    } else {
      return { ok: false, error: "No backend configured (see README)." };
    }
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }

  let jobId: string;
  try {
    jobId = await callRpc<string>(user.id, "create_receipt_scan_job", {
      p_storage_path: storagePath,
      p_original_filename: validation.safeName,
      p_mime_type: validation.mime,
      p_size_bytes: bytes.length,
    });
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }

  // Run the provider. Any failure completes the job as failed and
  // returns a manual-entry fallback — never a dead end (PRD E22).
  try {
    const provider = getOcrProvider();
    const raw = await provider.extract({ imageBytes: bytes, mimeType: validation.mime });
    const { getHouseholdData } = await import("@/server/data");
    const data = await getHouseholdData(user.id);
    const categories = (data?.categories ?? []).map((c) => ({ id: c.id, name: c.name }));
    const suggestions = normalizeOcrText(
      raw.rawText,
      raw.meanConfidence,
      categories,
      todayIST(),
      raw.lineConfidence,
    );
    const extracted = {
      provider: provider.name,
      mean_confidence: Number(raw.meanConfidence.toFixed(3)),
      merchant: suggestions.merchant?.value ?? null,
      amount_paise: suggestions.amountPaise?.value ?? null,
      expense_date: suggestions.expenseDate?.value ?? null,
      description: suggestions.description?.value ?? null,
      category_id: suggestions.categoryId?.value ?? null,
      original_filename: validation.safeName,
      mime_type: validation.mime,
    };
    await callRpc(user.id, "complete_receipt_scan_job", {
      p_job_id: jobId,
      p_status: "completed",
      p_extracted_data: extracted,
      p_error_code: null,
    });
    return { ok: true, jobId: String(jobId), suggestions, meanConfidence: raw.meanConfidence };
  } catch (e) {
    const code = e instanceof OcrError ? e.code : "ocr_failed";
    const message =
      e instanceof OcrError
        ? e.message
        : "Receipt scanning failed. Enter the details manually.";
    try {
      await callRpc(user.id, "complete_receipt_scan_job", {
        p_job_id: jobId,
        p_status: "failed",
        p_extracted_data: null,
        p_error_code: code,
      });
    } catch {
      // The job stays queued; the user still gets the fallback message.
    }
    return { ok: false, error: message };
  }
}

/**
 * After the user confirms the expense, attach the scanned receipt file
 * to it (same storage path the scan stored). A failed attach never
 * deletes or changes the expense — the receipt can be re-added from
 * the expense detail page.
 */
export async function attachScanToExpenseAction(
  expenseId: string,
  jobId: string,
): Promise<AttachScanResult> {
  const user = await requireSessionUser();
  const household = await getActiveHousehold(user.id);
  if (!household) return { ok: false, error: "You don't have an active household." };
  const job = await getScanJob(jobId);
  if (!job || job.household_id !== household.householdId) {
    return { ok: false, error: "Scan not found." };
  }
  if (job.status !== "completed" || !job.storage_path) {
    return { ok: false, error: "This scan has no receipt to attach." };
  }
  const extracted = (job.extracted_data ?? {}) as Record<string, unknown>;
  // Re-read the stored bytes to re-validate before attaching (the
  // file was validated at scan time; defence in depth, ARCH §10).
  let sizeBytes = 0;
  let mime = "image/jpeg";
  let originalName = "receipt";
  if (getBackendMode() === "local") {
    const stored = await readLocalReceipt(job.storage_path);
    if (!stored) return { ok: false, error: "The scanned receipt file is gone." };
    // The display name is the one recorded at scan time, not a
    // placeholder — the user sees the file they scanned.
    originalName = String(extracted.original_filename ?? "receipt");
    const validation = validateReceiptFile(new Uint8Array(stored), "", originalName);
    if (!validation.ok || !validation.mime) {
      return { ok: false, error: validation.error ?? "Invalid receipt file." };
    }
    sizeBytes = stored.length;
    mime = validation.mime;
    originalName = validation.safeName ?? originalName;
  } else {
    // Supabase mode: the SQL function re-checks MIME + size; the
    // stored scan metadata is authoritative here.
    originalName = String(extracted.original_filename ?? "receipt");
    mime = String(extracted.mime_type ?? "image/jpeg");
    const supabase = await createSupabaseServerClient();
    const dir = job.storage_path.split("/").slice(0, -1).join("/");
    const name = job.storage_path.split("/").pop() ?? "";
    const { data, error } = await supabase.storage.from("receipts").list(dir, { search: name });
    if (error || !data?.[0]?.metadata?.size) {
      return { ok: false, error: "The scanned receipt file is gone." };
    }
    sizeBytes = Number(data[0].metadata.size);
  }
  try {
    const attachmentId = await callRpc<string>(user.id, "create_expense_attachment", {
      p_expense_id: expenseId,
      p_storage_path: job.storage_path,
      p_original_filename: originalName,
      p_mime_type: mime,
      p_size_bytes: sizeBytes,
    });
    return { ok: true, attachmentId: String(attachmentId) };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}
