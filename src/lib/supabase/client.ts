import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Browser Supabase client (cookie-backed SSR sessions).
 *
 * STUBBED for Phase 1: no Supabase project exists yet, so the env vars
 * are placeholders. Callers must check `isSupabaseConfigured()` before
 * using the client; Phase 3 wires a real project and Phase 4 uses this
 * for auth. The service-role key is never used here.
 */
export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );
}

export function createClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error(
      "Supabase is not configured: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (see .env.example). No project exists yet — Phase 3.",
    );
  }
  return createBrowserClient(url, anonKey);
}
