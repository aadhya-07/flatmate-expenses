/**
 * Phase 9 integration test: the real Tesseract engine on the checked-in
 * receipt fixture. Skips when the `tesseract` binary is not installed
 * (same pattern as the Phase 3 TS↔SQL parity suite).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { normalizeOcrText } from "@/domains/ocr";
import { getOcrProvider, tesseractAvailable } from "@/server/ocr/tesseract";

function hasTesseract(): boolean {
  try {
    execSync("which tesseract", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("Tesseract OCR provider", () => {
  it("reads the sample receipt and the suggestions match the printed values", async () => {
    if (!hasTesseract() || !(await tesseractAvailable())) {
      console.log("SKIP: tesseract binary not installed");
      return;
    }
    const bytes = new Uint8Array(
      readFileSync(path.join(__dirname, "..", "fixtures", "receipt-sample.png")),
    );
    const provider = getOcrProvider();
    const raw = await provider.extract({ imageBytes: bytes, mimeType: "image/png" });
    expect(raw.meanConfidence).toBeGreaterThan(0.6);
    expect(raw.rawText).toMatch(/BIG BAZAAR/);
    const suggestions = normalizeOcrText(
      raw.rawText,
      raw.meanConfidence,
      [
        { id: "cat-groceries", name: "Groceries" },
        { id: "cat-other", name: "Other" },
      ],
      "2026-12-02",
      raw.lineConfidence,
    );
    expect(suggestions.merchant?.value).toBe("BIG BAZAAR");
    expect(suggestions.amountPaise?.value).toBe(123450);
    expect(suggestions.expenseDate?.value).toBe("2026-12-01");
    expect(suggestions.categoryId?.value).toBe("cat-groceries");
  }, 30_000);

  it("fails cleanly on non-image bytes", async () => {
    if (!hasTesseract() || !(await tesseractAvailable())) {
      console.log("SKIP: tesseract binary not installed");
      return;
    }
    const provider = getOcrProvider();
    // Tesseract exits non-zero on undecodable input.
    await expect(
      provider.extract({ imageBytes: new Uint8Array([1, 2, 3, 4]), mimeType: "image/png" }),
    ).rejects.toThrow();
  });
});
