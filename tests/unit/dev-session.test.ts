/**
 * Local-dev session cookie signing (dev-only, never production).
 * Pure crypto: no database, no Supabase.
 */
import { describe, expect, it } from "vitest";
import { signDevSession, verifyDevSession } from "@/server/auth/dev-session";

describe("dev-session cookie", () => {
  it("round-trips a user id and rejects tampering", () => {
    const userId = "11111111-1111-1111-1111-111111111111";
    const signed = signDevSession(userId);
    expect(verifyDevSession(signed)).toBe(userId);
    // Tampered user id.
    expect(verifyDevSession(signed.replace("11111111", "22222222"))).toBeNull();
    // Tampered signature.
    expect(verifyDevSession(`${userId}.deadbeef`)).toBeNull();
    expect(verifyDevSession(undefined)).toBeNull();
    expect(verifyDevSession("not-a-cookie")).toBeNull();
  });
});
