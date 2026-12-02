/**
 * Local-dev receipt storage (Phase 7, dev/E2E only — never production).
 *
 * Supabase mode uses the private `receipts` Storage bucket. With no
 * Supabase project configured, files land in a gitignored directory
 * under the app root, keyed by household/expense, and are served only
 * through the /api/receipts/[id] route, which re-checks the session
 * and household membership on every request — guessing a path never
 * yields a file. The metadata row (and its household) is still
 * created only through the create_expense_attachment SQL function.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export function localReceiptsRoot(): string {
  return path.join(process.cwd(), ".local-receipts");
}

/** Storage path recorded in the DB: local/<household>/<expense>/<file>. */
export function localStoragePath(
  householdId: string,
  expenseId: string,
  filename: string,
): string {
  return `local/${householdId}/${expenseId}/${filename}`;
}

/** On-disk path for a recorded storage_path (local mode only). */
export function localDiskPath(storagePath: string): string | null {
  const parts = storagePath.split("/");
  if (parts[0] !== "local" || parts.length !== 4) return null;
  return path.join(localReceiptsRoot(), parts[1], parts[2], parts[3]);
}

export async function writeLocalReceipt(
  householdId: string,
  expenseId: string,
  filename: string,
  bytes: Uint8Array,
): Promise<string> {
  const storagePath = localStoragePath(householdId, expenseId, filename);
  const diskPath = localDiskPath(storagePath);
  if (!diskPath) throw new Error("Invalid receipt storage path.");
  await mkdir(path.dirname(diskPath), { recursive: true });
  await writeFile(diskPath, bytes);
  return storagePath;
}

/**
 * Pre-expense scan storage (Phase 9): a receipt scanned from the Add
 * Expense sheet has no expense yet, so it lives under
 * `local/<household>/scans/<file>` until the user confirms the expense,
 * when create_expense_attachment records the same path. The 4-part
 * shape keeps localDiskPath/readLocalReceipt working unchanged.
 */
export function localScanStoragePath(householdId: string, filename: string): string {
  return `local/${householdId}/scans/${filename}`;
}

export async function writeLocalScan(
  householdId: string,
  filename: string,
  bytes: Uint8Array,
): Promise<string> {
  const storagePath = localScanStoragePath(householdId, filename);
  const diskPath = localDiskPath(storagePath);
  if (!diskPath) throw new Error("Invalid receipt storage path.");
  await mkdir(path.dirname(diskPath), { recursive: true });
  await writeFile(diskPath, bytes);
  return storagePath;
}

export async function readLocalReceipt(storagePath: string): Promise<Buffer | null> {
  const diskPath = localDiskPath(storagePath);
  if (!diskPath) return null;
  try {
    return await readFile(diskPath);
  } catch {
    return null;
  }
}
