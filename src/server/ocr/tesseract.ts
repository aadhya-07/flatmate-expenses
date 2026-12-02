/**
 * Receipt OCR provider — local Tesseract CLI (Phase 9, ARCH §10).
 *
 * Provider-neutral adapter contract from ARCHITECTURE §10: the rest of
 * the app only sees `ReceiptOcrProvider`. This implementation shells
 * out to the `tesseract` binary (Tesseract 5.x, no key, no network,
 * no third party — receipt images never leave this server). It is
 * server-only: it uses node:child_process and must never be imported
 * from client code.
 *
 * Availability: `tesseract` is installed in the dev VM (apt
 * tesseract-ocr 5.3.4). On a host without the binary (e.g. Vercel),
 * `tesseractAvailable()` returns false and scans fail cleanly with
 * `ocr_unavailable` — the manual form stays usable. A managed OCR
 * provider is the production decision still open (see DECISIONS.md).
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export type OcrErrorCode = "ocr_unavailable" | "ocr_timeout" | "ocr_failed";

export class OcrError extends Error {
  code: OcrErrorCode;
  constructor(code: OcrErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface OcrRawResult {
  /** Reconstructed plain text, one line per row. */
  rawText: string;
  /** 0–1 mean word confidence across the page. */
  meanConfidence: number;
  /** Per-line mean word confidence, keyed by the reconstructed line. */
  lineConfidence: Map<string, number>;
}

export interface ReceiptOcrProvider {
  name: string;
  extract(input: { imageBytes: Uint8Array; mimeType: string }): Promise<OcrRawResult>;
}

const OCR_TIMEOUT_MS = 30_000;
const TESSERACT_PSM = "6"; // Assume a uniform block of text (a receipt).

let availabilityCache: boolean | null = null;

function run(command: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const err = error as NodeJS.ErrnoException & { killed?: boolean };
        if (err.killed) reject(new OcrError("ocr_timeout", "Receipt scanning timed out."));
        else reject(error);
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** True when the `tesseract` binary runs on this host (cached). */
export async function tesseractAvailable(): Promise<boolean> {
  if (availabilityCache !== null) return availabilityCache;
  try {
    await run("tesseract", ["--version"], 5_000);
    availabilityCache = true;
  } catch {
    availabilityCache = false;
  }
  return availabilityCache;
}

/**
 * Parse Tesseract TSV output (level 5 = word rows) into lines with
 * per-line confidence. `conf` is -1 for non-word rows; those are
 * skipped. Returns the reconstructed text plus confidences in 0–1.
 */
export function parseTesseractTsv(tsv: string): OcrRawResult {
  const rows = tsv.split(/\r?\n/).slice(1); // Skip the header row.
  // Key: block/par/line; value: words in reading order with confidences.
  const lines = new Map<string, Array<{ text: string; conf: number }>>();
  const order: string[] = [];
  for (const row of rows) {
    if (!row.trim()) continue;
    const cols = row.split("\t");
    if (cols.length < 12) continue;
    const level = Number(cols[0]);
    if (level !== 5) continue; // Words only.
    const conf = Number(cols[10]);
    const text = (cols[11] ?? "").trim();
    if (!text || conf < 0) continue;
    const key = `${cols[1]}:${cols[2]}:${cols[3]}:${cols[4]}`;
    if (!lines.has(key)) {
      lines.set(key, []);
      order.push(key);
    }
    lines.get(key)?.push({ text, conf: conf / 100 });
  }
  const lineTexts: string[] = [];
  const lineConfidence = new Map<string, number>();
  let confSum = 0;
  let confCount = 0;
  for (const key of order) {
    const words = lines.get(key) ?? [];
    if (words.length === 0) continue;
    const line = words.map((w) => w.text).join(" ");
    const mean = words.reduce((s, w) => s + w.conf, 0) / words.length;
    lineTexts.push(line);
    lineConfidence.set(line, mean);
    for (const w of words) {
      confSum += w.conf;
      confCount += 1;
    }
  }
  return {
    rawText: lineTexts.join("\n"),
    meanConfidence: confCount === 0 ? 0 : confSum / confCount,
    lineConfidence,
  };
}

export class TesseractOcrProvider implements ReceiptOcrProvider {
  name = "tesseract-local";

  async extract(input: { imageBytes: Uint8Array; mimeType: string }): Promise<OcrRawResult> {
    if (!(await tesseractAvailable())) {
      throw new OcrError(
        "ocr_unavailable",
        "Receipt scanning isn't available on this server. Enter the details manually.",
      );
    }
    const ext =
      input.mimeType === "image/png"
        ? "png"
        : input.mimeType === "image/webp"
          ? "webp"
          : input.mimeType === "image/gif"
            ? "gif"
            : "jpg";
    const dir = await mkdtemp(path.join(tmpdir(), "fe-ocr-"));
    const file = path.join(dir, `receipt.${ext}`);
    try {
      await writeFile(file, input.imageBytes);
      let stdout: string;
      try {
        ({ stdout } = await run(
          "tesseract",
          [file, "stdout", "--psm", TESSERACT_PSM, "tsv"],
          OCR_TIMEOUT_MS,
        ));
      } catch (e) {
        if (e instanceof OcrError) throw e;
        throw new OcrError("ocr_failed", "Receipt scanning failed. Enter the details manually.");
      }
      return parseTesseractTsv(stdout);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/** The provider used by the scan action (local Tesseract, Phase 9). */
export function getOcrProvider(): ReceiptOcrProvider {
  return new TesseractOcrProvider();
}
