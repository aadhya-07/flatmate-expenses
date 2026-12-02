/**
 * Current-user resolution (ARCHITECTURE §9).
 *
 * Supabase mode: the user comes from the Supabase Auth session
 * (cookie-backed SSR client) and the profile row. Local-dev mode:
 * the signed dev-session cookie + the local Postgres profile row.
 * No mode: null — pages render the setup notice.
 *
 * Never trust a household/member id sent by the browser: every data
 * function re-derives membership from the session user id.
 */
import { cookies } from "next/headers";
import { createClient as createSupabaseServerClient } from "@/lib/supabase/server";
import { verifyDevSession, DEV_SESSION_COOKIE } from "@/server/auth/dev-session";
import { localQueryAsUser } from "@/server/db/local";
import { getBackendMode } from "@/server/mode";

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  upiId: string | null;
}

interface ProfileRow {
  id: string;
  display_name: string;
  upi_id: string | null;
  email: string;
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    const { data: profile } = await supabase
      .from("profiles")
      .select("id, display_name, upi_id")
      .eq("id", data.user.id)
      .maybeSingle();
    const p = profile as unknown as
      | { id: string; display_name: string; upi_id: string | null }
      | null;
    return {
      id: data.user.id,
      email: data.user.email ?? "",
      displayName:
        p?.display_name ??
        (data.user.user_metadata?.display_name as string | undefined) ??
        "",
      upiId: p?.upi_id ?? null,
    };
  }
  if (mode === "local") {
    const cookieStore = await cookies();
    const userId = verifyDevSession(cookieStore.get(DEV_SESSION_COOKIE)?.value);
    if (!userId) return null;
    // Scoped to the user so the auth shim's auth.uid() matches the
    // profiles_select RLS policy (self) even when the DB connection
    // is not a superuser that bypasses RLS.
    const rows = await localQueryAsUser<ProfileRow>(
      userId,
      `select p.id, p.display_name, p.upi_id, u.email
         from public.profiles p
         join auth.users u on u.id = p.id
        where p.id = $1`,
      [userId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      upiId: row.upi_id,
    };
  }
  return null;
}

export async function requireSessionUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw new Error("Not signed in.");
  return user;
}
