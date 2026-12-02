/**
 * Receipt file validation (Phase 7 — storage only, no OCR).
 *
 * ARCHITECTURE §10: validate file type, size, dimensions and bytes;
 * never trust the filename or the client-provided MIME type alone.
 * The server action re-validates with this module before any upload,
 * and the SQL function re-checks MIME + size before recording metadata.
 */
export const RECEIPT_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
export const RECEIPT_MAX_DIMENSION_PX = 8000;

export const RECEIPT_ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;

export type ReceiptMimeType = (typeof RECEIPT_ALLOWED_MIME_TYPES)[number];

/** Magic-byte signatures, in the order checked. */
const SIGNATURES: Array<{ mime: ReceiptMimeType; bytes: number[] }> = [
  { mime: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { mime: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: "image/gif", bytes: [0x47, 0x49, 0x46, 0x38] }, // "GIF8"
  // WebP: "RIFF" … "WEBP" at offset 8.
  { mime: "image/webp", bytes: [0x52, 0x49, 0x46, 0x46] },
];

function matchesPrefix(bytes: Uint8Array, prefix: number[]): boolean {
  return prefix.every((b, i) => bytes[i] === b);
}

/** Detect the real MIME type from magic bytes, ignoring the declared type. */
export function detectReceiptMimeType(bytes: Uint8Array): ReceiptMimeType | null {
  for (const sig of SIGNATURES) {
    if (sig.mime === "image/webp") {
      if (
        matchesPrefix(bytes, sig.bytes) &&
        bytes.length >= 12 &&
        bytes[8] === 0x57 && // W
        bytes[9] === 0x45 && // E
        bytes[10] === 0x42 && // B
        bytes[11] === 0x50 // P
      ) {
        return "image/webp";
      }
      continue;
    }
    if (matchesPrefix(bytes, sig.bytes)) return sig.mime;
  }
  return null;
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] * 256 + bytes[offset + 1]) | 0;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] * 2 ** 24 +
    bytes[offset + 1] * 2 ** 16 +
    bytes[offset + 2] * 2 ** 8 +
    bytes[offset + 3]
  );
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] + bytes[offset + 1] * 256;
}

/**
 * Image dimensions from the file header (no decoder dependency).
 * Supports PNG (IHDR), GIF (header), JPEG (first SOF marker) and
 * WebP (VP8/VP8L/VP8X). Returns null when the dimensions cannot be
 * read — the caller treats that as invalid, never as "unknown, allow".
 */
export function readImageDimensions(
  bytes: Uint8Array,
  mime: ReceiptMimeType,
): { width: number; height: number } | null {
  if (mime === "image/png") {
    if (bytes.length < 24) return null;
    return { width: readU32BE(bytes, 16), height: readU32BE(bytes, 20) };
  }
  if (mime === "image/gif") {
    if (bytes.length < 10) return null;
    return { width: readU16LE(bytes, 6), height: readU16LE(bytes, 8) };
  }
  if (mime === "image/webp") {
    if (bytes.length < 30) return null;
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X") {
      if (bytes.length < 30) return null;
      return {
        width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)),
        height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)),
      };
    }
    if (chunk === "VP8L") {
      if (bytes.length < 25) return null;
      const b = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
    }
    if (chunk === "VP8 ") {
      if (bytes.length < 30) return null;
      // Lossy VP8: 14-bit width/height at offset 26 (little-endian).
      return {
        width: readU16LE(bytes, 26) & 0x3fff,
        height: readU16LE(bytes, 28) & 0x3fff,
      };
    }
    return null;
  }
  // JPEG: walk markers to the first Start-Of-Frame (0xC0–0xCF except
  // 0xC4, 0xC8, 0xCC). SOF segment: length, precision, height, width.
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = readU16BE(bytes, offset + 2);
    if (length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: readU16BE(bytes, offset + 7), height: readU16BE(bytes, offset + 5) };
    }
    offset += 2 + length;
  }
  return null;
}

/** Strip path components and unsafe characters; keep a readable name. */
export function sanitizeReceiptFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "receipt";
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/_+/g, "_");
  const trimmed = cleaned.replace(/^_+|_+$/g, "").slice(0, 100);
  return trimmed === "" || trimmed === "." ? "receipt" : trimmed;
}

export interface ReceiptValidation {
  ok: boolean;
  error?: string;
  mime?: ReceiptMimeType;
  dimensions?: { width: number; height: number };
  safeName?: string;
}

/**
 * Full validation of an uploaded receipt's bytes. Returns the detected
 * (not declared) MIME type and a sanitized filename on success.
 */
export function validateReceiptFile(
  bytes: Uint8Array,
  declaredMime: string,
  originalName: string,
): ReceiptValidation {
  if (bytes.length < 1) return { ok: false, error: "The receipt file is empty." };
  if (bytes.length > RECEIPT_MAX_BYTES) {
    return { ok: false, error: "Receipt must be at most 5 MB." };
  }
  const mime = detectReceiptMimeType(bytes);
  if (!mime) {
    return {
      ok: false,
      error: "Receipt must be a JPEG, PNG, WebP or GIF image.",
    };
  }
  if (declaredMime !== "" && declaredMime !== mime) {
    return {
      ok: false,
      error: `File contents are ${mime}, not ${declaredMime}.`,
    };
  }
  const dimensions = readImageDimensions(bytes, mime);
  if (!dimensions || dimensions.width < 1 || dimensions.height < 1) {
    return { ok: false, error: "Could not read the image dimensions." };
  }
  if (
    dimensions.width > RECEIPT_MAX_DIMENSION_PX ||
    dimensions.height > RECEIPT_MAX_DIMENSION_PX
  ) {
    return {
      ok: false,
      error: `Image is too large (${dimensions.width}×${dimensions.height}px).`,
    };
  }
  return { ok: true, mime, dimensions, safeName: sanitizeReceiptFilename(originalName) };
}
