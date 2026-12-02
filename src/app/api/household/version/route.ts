/**
 * Household version endpoint (Phase 10 realtime polling, ARCH §11).
 *
 * GET /api/household/version → { version } — a hash of "what changed"
 * for the caller's household, computed by the household_version SQL
 * function (membership-checked, no financial data in the payload).
 * Clients poll this cheaply and refetch only when it moves. Local-dev
 * mode has no Supabase Realtime channel, so polling is the realtime
 * mechanism there; in Supabase mode it is the same fallback (see
 * HouseholdRefresher).
 */
import { NextResponse } from "next/server";
import { requireSessionUser } from "@/server/auth/session";
import { callRpc, getActiveHousehold } from "@/server/data";

// Reads the session cookie at request time: always dynamic, never
// cached (same pattern as the Phase 6–8 API routes).
export async function GET() {
  try {
    const user = await requireSessionUser();
    const household = await getActiveHousehold(user.id);
    if (!household) return NextResponse.json({ error: "No active household." }, { status: 404 });
    const version = await callRpc<string | null>(user.id, "household_version", {
      p_household_id: household.householdId,
    });
    if (!version) return NextResponse.json({ error: "Not a household member." }, { status: 403 });
    return NextResponse.json({ version });
  } catch {
    return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
  }
}
