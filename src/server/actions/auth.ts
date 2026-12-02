/**
 * Auth server actions (ARCHITECTURE §6, §9; PRD §5.1).
 *
 * Supabase mode: Supabase Auth (signUp / signInWithPassword /
 * resetPasswordForEmail / updateUser) via the SSR server client.
 * Local-dev mode: the same form validation, then a scrypt-hashed
 * password in the dev-only `local_dev_credentials` table and a
 * signed dev-session cookie. Local-dev auth is NOT real auth — it
 * exists only so the flow can be exercised end-to-end without a
 * Supabase project, and it is disabled in production.
 *
 * No phone number anywhere (DECISIONS.md).
 */
"use server";

import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient as createSupabaseServerClient } from "@/lib/supabase/server";
import {
  loginSchema,
  resetRequestSchema,
  signupSchema,
  updatePasswordSchema,
} from "@/lib/validation";
import { signDevSession, DEV_SESSION_COOKIE } from "@/server/auth/dev-session";
import { getActiveHousehold } from "@/server/data";
import {
  ensureLocalDevCredentials,
  localQuery,
} from "@/server/db/local";
import { getBackendMode } from "@/server/mode";

export type AuthResult =
  | { ok: true; needsConfirmation?: boolean }
  | { ok: false; error: string; fieldErrors?: Record<string, string> };

function fieldErrors(e: unknown): Record<string, string> {
  if (e && typeof e === "object" && "flatten" in e) {
    const flat = (e as { flatten: () => { fieldErrors: Record<string, string[]> } }).flatten();
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(flat.fieldErrors)) {
      if (v?.[0]) out[k] = v[0];
    }
    return out;
  }
  return {};
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64).toString("hex");
  return (
    candidate.length === hash.length &&
    timingSafeEqual(Buffer.from(candidate), Buffer.from(hash))
  );
}

async function afterAuthRedirect(userId: string): Promise<void> {
  const household = await getActiveHousehold(userId);
  redirect(household ? "/home" : "/onboarding");
}

export async function signupAction(
  _prev: AuthResult | null,
  formData: FormData,
): Promise<AuthResult> {
  const parsed = signupSchema.safeParse({
    displayName: formData.get("displayName"),
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const { displayName, email, password } = parsed.data;
  const mode = getBackendMode();

  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { display_name: displayName } },
    });
    if (error) {
      if (/already registered|already exists/i.test(error.message)) {
        return { ok: false, error: "An account with this email already exists. Try logging in." };
      }
      return { ok: false, error: error.message };
    }
    const user = data.user;
    if (!user) return { ok: false, error: "Signup failed. Please try again." };
    // Create the profile row (RLS: insert self). If email confirmation
    // is on there is no session yet — the profile is created on first
    // login instead (see loginAction).
    if (data.session) {
      await supabase.from("profiles").upsert({ id: user.id, display_name: displayName });
      revalidatePath("/");
      await afterAuthRedirect(user.id);
    }
    return { ok: true, needsConfirmation: true };
  }

  if (mode === "local") {
    await ensureLocalDevCredentials();
    const existing = await localQuery<{ id: string }>(
      `select user_id as id from public.local_dev_credentials where lower(email) = lower($1)`,
      [email],
    );
    if (existing.length > 0) {
      return { ok: false, error: "An account with this email already exists. Try logging in." };
    }
    const id = randomUUID();
    await localQuery(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
    await localQuery(
      `insert into public.profiles (id, display_name) values ($1, $2)`,
      [id, displayName],
    );
    await localQuery(
      `insert into public.local_dev_credentials (user_id, email, password_hash) values ($1, $2, $3)`,
      [id, email, hashPassword(password)],
    );
    const cookieStore = await cookies();
    cookieStore.set(DEV_SESSION_COOKIE, signDevSession(id), {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    });
    await afterAuthRedirect(id);
  }

  return { ok: false, error: "Auth is not configured: set up a Supabase project or LOCAL_DEV_DATABASE_URL (see README)." };
}

export async function loginAction(
  _prev: AuthResult | null,
  formData: FormData,
): Promise<AuthResult> {
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const { email, password } = parsed.data;
  const mode = getBackendMode();

  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      if (/invalid login|invalid credentials/i.test(error.message)) {
        return { ok: false, error: "Wrong email or password." };
      }
      if (/email not confirmed/i.test(error.message)) {
        return { ok: false, error: "Please confirm your email first — check your inbox for the confirmation link." };
      }
      return { ok: false, error: error.message };
    }
    const user = data.user;
    if (!user) return { ok: false, error: "Login failed. Please try again." };
    // Profile may not exist yet if signup needed email confirmation.
    const { data: profile } = await supabase
      .from("profiles")
      .select("id")
      .eq("id", user.id)
      .maybeSingle();
    if (!profile) {
      const displayName =
        (user.user_metadata?.display_name as string | undefined) ?? "Flatmate";
      await supabase.from("profiles").upsert({ id: user.id, display_name: displayName });
    }
    revalidatePath("/");
    await afterAuthRedirect(user.id);
  }

  if (mode === "local") {
    await ensureLocalDevCredentials();
    const rows = await localQuery<{ user_id: string; password_hash: string }>(
      `select user_id, password_hash from public.local_dev_credentials where lower(email) = lower($1)`,
      [email],
    );
    const row = rows[0];
    if (!row || !verifyPassword(password, row.password_hash)) {
      return { ok: false, error: "Wrong email or password." };
    }
    const cookieStore = await cookies();
    cookieStore.set(DEV_SESSION_COOKIE, signDevSession(row.user_id), {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    });
    revalidatePath("/");
    await afterAuthRedirect(row.user_id);
  }

  return { ok: false, error: "Auth is not configured: set up a Supabase project or LOCAL_DEV_DATABASE_URL (see README)." };
}

export async function logoutAction(): Promise<void> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut();
  } else if (mode === "local") {
    const cookieStore = await cookies();
    cookieStore.delete(DEV_SESSION_COOKIE);
  }
  revalidatePath("/");
  redirect("/login");
}

export async function requestResetAction(
  _prev: AuthResult | null,
  formData: FormData,
): Promise<AuthResult> {
  const parsed = resetRequestSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return { ok: false, error: "Enter a valid email address.", fieldErrors: fieldErrors(parsed.error) };
  }
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const base = process.env.APP_BASE_URL ?? "http://localhost:3000";
    const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
      redirectTo: `${base}/reset-password/update`,
    });
    if (error) return { ok: false, error: error.message };
    // Generic success either way — do not reveal whether the email exists.
    return { ok: true };
  }
  if (mode === "local") {
    return {
      ok: false,
      error:
        "Password reset needs a Supabase project — local-dev mode cannot send email. " +
        "In local-dev mode, sign up a fresh account instead.",
    };
  }
  return { ok: false, error: "Auth is not configured (see README)." };
}

export async function updatePasswordAction(
  _prev: AuthResult | null,
  formData: FormData,
): Promise<AuthResult> {
  const parsed = updatePasswordSchema.safeParse({ password: formData.get("password") });
  if (!parsed.success) {
    return { ok: false, error: "Please review the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  }
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
    if (error) return { ok: false, error: error.message };
    redirect("/login");
  }
  if (mode === "local") {
    return {
      ok: false,
      error: "Password reset is not available in local-dev mode (see README).",
    };
  }
  return { ok: false, error: "Auth is not configured (see README)." };
}
