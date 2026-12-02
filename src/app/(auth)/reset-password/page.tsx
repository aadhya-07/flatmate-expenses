"use client";

/** Request a password-reset link (PRD §5.1). Generic success message
 * either way — the action does not reveal whether the email exists. */
import { useActionState } from "react";
import Link from "next/link";
import { requestResetAction, type AuthResult } from "@/server/actions/auth";

export default function Page() {
  const [state, action, pending] = useActionState<AuthResult | null, FormData>(
    requestResetAction,
    null,
  );
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col justify-center gap-6 px-6 py-10">
      <header>
        <p className="text-xs font-semibold tracking-[0.2em] text-muted uppercase">
          Flatmate Expenses
        </p>
        <h1 className="mt-2 text-3xl font-bold">Reset password</h1>
        <p className="mt-1 text-muted">
          We&rsquo;ll email you a link to set a new password.
        </p>
      </header>
      {state?.ok && (
        <p role="status" className="rounded-xl bg-surface-muted px-4 py-3 text-sm">
          If an account exists for that email, a reset link is on its way.
        </p>
      )}
      {state && !state.ok && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {state.error}
        </p>
      )}
      <form action={action} className="space-y-4">
        <div>
          <label htmlFor="email" className="text-xs font-semibold tracking-wide text-muted uppercase">
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="aarav@example.com"
            className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
          />
          {state?.ok === false && state.fieldErrors?.email && (
            <p className="mt-1 text-sm text-owe">{state.fieldErrors.email}</p>
          )}
        </div>
        <button
          type="submit"
          disabled={pending}
          className="min-h-12 w-full rounded-lg bg-primary py-3 text-base font-semibold text-primary-foreground disabled:opacity-50"
        >
          {pending ? "Sending…" : "Send reset link"}
        </button>
      </form>
      <Link href="/login" className="text-sm font-semibold text-primary">
        ← Back to log in
      </Link>
    </main>
  );
}
