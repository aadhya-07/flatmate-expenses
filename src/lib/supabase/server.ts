import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

/**
 * Server Supabase client for Server Components, Server Actions and Route
 * Handlers (cookie-backed SSR sessions, @supabase/ssr).
 *
 * STUBBED for Phase 1: no Supabase project exists yet. Throws a clear
 * error until the env vars are set in Phase 3. Never use the
 * service-role key here — RLS + narrowly scoped SQL functions are the
 * financial integrity boundary (ARCHITECTURE §8–§9).
 */
export async function createClient(): Promise<SupabaseClient> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error(
      "Supabase is not configured: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (see .env.example). No project exists yet — Phase 3.",
    );
  }
  const cookieStore = await cookies();
  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options),
          );
        } catch {
          // Called from a Server Component: setting cookies is not
          // possible there; the proxy (Phase 4) refreshes the session.
        }
      },
    },
  });
}
