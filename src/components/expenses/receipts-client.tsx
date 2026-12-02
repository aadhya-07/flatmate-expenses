"use client";

/**
 * Receipt attachments on the expense detail page (Phase 7).
 *
 * Camera capture + file picker, image-only, 5 MB max (validated in
 * src/domains/receipts and re-checked by the SQL function). Each
 * attachment opens via a short-lived signed URL (Supabase) or the
 * auth-checked /api/receipts/[id] route (local dev). Deleting an
 * attachment never deletes the expense.
 */
import { useActionState, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  deleteReceiptAction,
  getReceiptUrlAction,
  uploadReceiptAction,
  type ReceiptActionResult,
} from "@/server/actions/receipts";
import type { AttachmentRow } from "@/server/data";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ReceiptsSection({
  expenseId,
  attachments,
}: {
  expenseId: string;
  attachments: AttachmentRow[];
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState<ReceiptActionResult | null, FormData>(
    uploadReceiptAction.bind(null, expenseId),
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function openReceipt(id: string) {
    setBusyId(id);
    const res = await getReceiptUrlAction(id);
    setBusyId(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (!res.url) {
      setError("Could not open the receipt.");
      return;
    }
    window.open(res.url, "_blank", "noopener,noreferrer");
  }

  return (
    <section className="rounded-card border border-border bg-surface p-5">
      <h2 className="font-bold">Receipts &amp; notes ({attachments.length})</h2>
      {state && !state.ok && (
        <p role="alert" className="mt-2 rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {state.error}
        </p>
      )}
      {state?.ok && (
        <p role="status" className="mt-2 rounded-xl bg-surface-muted px-4 py-3 text-sm">
          Receipt attached.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {error}
        </p>
      )}
      {attachments.length === 0 ? (
        <p className="mt-2 text-sm text-muted">
          No receipts attached yet. Receipts are stored privately — only household members can open them.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {attachments.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-2 rounded-card border border-border px-4 py-3 text-sm">
              <button
                type="button"
                disabled={busyId === a.id}
                onClick={() => openReceipt(a.id)}
                className="min-w-0 flex-1 text-left disabled:opacity-50"
              >
                <span className="block truncate font-semibold">{a.originalFilename}</span>
                <span className="block text-xs text-muted">
                  {formatBytes(a.sizeBytes)} · {a.mimeType}
                </span>
              </button>
              <button
                type="button"
                disabled={busyId === a.id}
                onClick={async () => {
                  setBusyId(a.id);
                  const res = await deleteReceiptAction(a.id);
                  setBusyId(null);
                  if (!res.ok) setError(res.error);
                  else router.refresh();
                }}
                className="min-h-9 shrink-0 rounded-lg border border-border px-3 text-xs font-semibold text-owe disabled:opacity-50"
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      <form action={action} className="mt-4">
        <label htmlFor="receipt-file" className="text-xs font-semibold tracking-wide text-muted uppercase">
          Add receipt — camera or upload (JPEG, PNG, WebP or GIF, max 5 MB)
        </label>
        <input
          ref={fileRef}
          id="receipt-file"
          name="file"
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          capture="environment"
          required
          onChange={(e) => {
            // Submit as soon as a file is picked.
            if (e.target.files?.length) e.target.form?.requestSubmit();
          }}
          className="mt-2 block w-full text-sm file:mr-3 file:min-h-11 file:rounded-lg file:border-0 file:bg-primary file:px-4 file:text-sm file:font-semibold file:text-primary-foreground"
        />
        <p className="mt-1 text-xs text-muted">
          {pending ? "Uploading…" : "Receipts are suggestions only in Phase 9 — for now they are stored as proof."}
        </p>
      </form>
    </section>
  );
}
