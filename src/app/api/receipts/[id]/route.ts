/**
 * GET /api/receipts/[id] — local-dev receipt delivery (Phase 7).
 *
 * Supabase mode never uses this route: clients get a 60-second signed
 * URL from the private bucket instead. In local mode the file is
 * streamed only after re-checking the session and that the requester
 * is a member of the attachment's household — a guessed attachment id
 * or path yields nothing.
 */
import { getSessionUser } from "@/server/auth/session";
import { getActiveHousehold, getAttachment } from "@/server/data";
import { getBackendMode } from "@/server/mode";
import { readLocalReceipt } from "@/server/receipts/local-store";


export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (getBackendMode() !== "local") {
    return new Response("Receipts are served by signed URL in this mode.", { status: 404 });
  }
  const user = await getSessionUser();
  if (!user) return new Response("Not signed in.", { status: 401 });
  const { id } = await params;
  const attachment = await getAttachment(id);
  if (!attachment || attachment.deletedAt) {
    return new Response("Receipt not found.", { status: 404 });
  }
  const household = await getActiveHousehold(user.id);
  if (!household || household.householdId !== attachment.householdId) {
    return new Response("Receipt not found.", { status: 404 });
  }
  const bytes = await readLocalReceipt(attachment.storagePath);
  if (!bytes) return new Response("Receipt not found.", { status: 404 });
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": attachment.mimeType,
      "content-length": String(bytes.length),
      "cache-control": "private, no-store",
      "content-disposition": `inline; filename="${attachment.originalFilename.replace(/"/g, "")}"`,
    },
  });
}
