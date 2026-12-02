"use client";

/**
 * Set a new password after following a reset link (PRD §5.1).
 *
 * Supabase sends the user here with a recovery token in the URL
 * hash. The browser Supabase client detects that session on load
 * and persists it to cookies, after which the server action's
 * updateUser works. In local-dev mode there is no email, so this
 * page explains that instead.
 */
import { useEffect, useState } from "react";
import { useActionState } from "react";
import Link from "next/link";
import { updatePasswordAction, type AuthResult } from "@/server/actions/auth";
import { createClient, isSupabaseConfigured } from "@/lib/supabase/client";

export default function Page() {
  const [state, action, pending] = useActionState<AuthResult | null, FormData>(
    updatePasswordAction,
    null,
  );
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);

  useEffect(() => {
    if (!isSupabaseConfigured()) return;
    let cancelled = false;
    createClient()
      .auth.getSession()
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) setSessionError(error.message);
        else setSessionReady(Boolean(data.session));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col justify-center gap-6 px-6 py-10">
      <header>
        <p className="text-xs font-semibold tracking-[0.2em] text-muted uppercase">
          Flatmate Expenses
        </p>
        <h1 className="mt-2 text-3xl font-bold">Set a new password</h1>
      </header>
      {!isSupabaseConfigured() && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          Password reset needs a Supabase project — local-dev mode cannot
          send email. In local-dev mode, sign up a fresh account instead.
        </p>
      )}
      {isSupabaseConfigured() && sessionError && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {sessionError}
        </p>
      )}
      {isSupabaseConfigured() && !sessionReady && !sessionError && (
        <p className="text-sm text-muted">Checking your reset link…</p>
      )}
      {state && !state.ok && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {state.error}
        </p>
      )}
      <form action={action} className="space-y-4">
        <div>
          <label htmlFor="password" className="text-xs font-semibold tracking-wide text-muted uppercase">
            New password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
          />
          {state?.ok === false && state.fieldErrors?.password && (
            <p className="mt-1 text-sm text-owe">{state.fieldErrors.password}</p>
          )}
        </div>
        <button
          type="submit"
          disabled={pending || (isSupabaseConfigured() && !sessionReady)}
          className="min-h-12 w-full rounded-lg bg-primary py-3 text-base font-semibold text-primary-foreground disabled:opacity-50"
        >
          {pending ? "Saving…" : "Set new password"}
        </button>
      </form>
      <Link href="/login" className="text-sm font-semibold text-primary">
        ← Back to log in
      </Link>
    </main>
  );
}
