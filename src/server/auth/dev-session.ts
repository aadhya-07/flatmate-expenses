/**
 * Local-dev session cookie (DEV ONLY — never in production).
 *
 * When there is no Supabase project, local development and the
 * Playwright smoke tests still need a signed-in user. This module
 * signs a cookie `userId.hmac` with an HMAC secret: LOCAL_DEV_SESSION_SECRET
 * when set, otherwise a deterministic hash of the dev database URL
 * (stable across the proxy/actions module instances — see below).
 * or when a Supabase project is configured.
 *
 * The password for a local-dev account is stored as a scrypt hash in
 * a `local_dev_credentials` table created lazily by
 * src/server/db/local.ts — that table is dev-only scaffolding, not
 * part of the product schema, and is never created in Supabase mode.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const DEV_SESSION_COOKIE = "fe-dev-session";

function assertDevOnly(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Local-dev sessions are disabled in production.");
  }
}

let secret = process.env.LOCAL_DEV_SESSION_SECRET;
if (!secret) {
  // Deterministic fallback, NOT a random per-boot secret: the proxy
  // (middleware runtime) and the server actions/pages run as separate
  // module instances, so a random secret generated at import time
  // would sign cookies one instance cannot verify — every login
  // would bounce straight back to /login. Deriving from the dev
  // database URL keeps the secret stable within one dev setup and
  // different across setups. Still dev-only: never production auth.
  secret = createHash("sha256")
    .update(
      `flatmate-expenses-dev-session:${process.env.LOCAL_DEV_DATABASE_URL ?? "no-db"}`,
    )
    .digest("hex");
}

export function signDevSession(userId: string): string {
  assertDevOnly();
  const hmac = createHmac("sha256", secret as string)
    .update(userId)
    .digest("hex");
  return `${userId}.${hmac}`;
}

export function verifyDevSession(value: string | undefined | null): string | null {
  assertDevOnly();
  if (!value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const userId = value.slice(0, dot);
  const given = value.slice(dot + 1);
  const expected = createHmac("sha256", secret as string)
    .update(userId)
    .digest("hex");
  if (given.length !== expected.length) return null;
  try {
    if (!timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      return null;
    }
  } catch {
    return null;
  }
  // UUID-shaped user ids only.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
    return null;
  }
  return userId;
}
