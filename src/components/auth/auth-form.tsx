"use client";

/**
 * Sign up / Log in form (PRD §5.1; Stitch auth screen).
 * Email + password only — NO phone number (DECISIONS.md).
 * Inline errors under each field, form-level message on top,
 * submitting state disables the button. Uses useActionState with
 * the auth server actions.
 */
import Link from "next/link";
import { useActionState } from "react";
import { loginAction, signupAction, type AuthResult } from "@/server/actions/auth";

function Field({
  id,
  label,
  type = "text",
  autoComplete,
  defaultValue,
  error,
  placeholder,
}: {
  id: string;
  label: string;
  type?: string;
  autoComplete?: string;
  defaultValue?: string;
  error?: string;
  placeholder?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="text-xs font-semibold tracking-wide text-muted uppercase">
        {label}
      </label>
      <input
        id={id}
        name={id}
        type={type}
        autoComplete={autoComplete}
        defaultValue={defaultValue}
        placeholder={placeholder}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary aria-[invalid=true]:border-owe"
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-owe">
          {error}
        </p>
      )}
    </div>
  );
}

export function AuthForm({ mode }: { mode: "signup" | "login" }) {
  const isSignup = mode === "signup";
  const [state, action, pending] = useActionState<AuthResult | null, FormData>(
    isSignup ? signupAction : loginAction,
    null,
  );

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col justify-center gap-6 px-6 py-10">
      <header>
        <p className="text-xs font-semibold tracking-[0.2em] text-muted uppercase">
          Flatmate Expenses
        </p>
        <h1 className="mt-2 text-3xl font-bold">
          {isSignup ? "Create your account" : "Welcome back"}
        </h1>
        <p className="mt-1 text-muted">
          Transparent shared living expenses without the awkwardness.
        </p>
      </header>

      <div className="grid grid-cols-2 rounded-xl bg-surface-muted p-1" role="tablist">
        <Link
          href="/signup"
          role="tab"
          aria-selected={isSignup}
          className={`min-h-11 rounded-lg py-3 text-center text-sm font-semibold ${isSignup ? "bg-primary text-primary-foreground" : ""}`}
        >
          Sign up
        </Link>
        <Link
          href="/login"
          role="tab"
          aria-selected={!isSignup}
          className={`min-h-11 rounded-lg py-3 text-center text-sm font-semibold ${!isSignup ? "bg-primary text-primary-foreground" : ""}`}
        >
          Log in
        </Link>
      </div>

      {state?.ok && state.needsConfirmation && (
        <p role="status" className="rounded-xl bg-surface-muted px-4 py-3 text-sm">
          Account created — check your inbox for the confirmation link,
          then log in.
        </p>
      )}
      {state && !state.ok && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {state.error}
        </p>
      )}

      <form action={action} className="space-y-4">
        {isSignup && (
          <Field
            id="displayName"
            label="Full name"
            autoComplete="name"
            placeholder="Aarav Sharma"
            error={state?.ok === false ? state.fieldErrors?.displayName : undefined}
          />
        )}
        <Field
          id="email"
          label="Email"
          type="email"
          autoComplete="email"
          placeholder="aarav@example.com"
          error={state?.ok === false ? state.fieldErrors?.email : undefined}
        />
        <Field
          id="password"
          label="Password"
          type="password"
          autoComplete={isSignup ? "new-password" : "current-password"}
          placeholder={isSignup ? "At least 8 characters" : "Your password"}
          error={state?.ok === false ? state.fieldErrors?.password : undefined}
        />
        <button
          type="submit"
          disabled={pending}
          className="min-h-12 w-full rounded-lg bg-primary py-3 text-base font-semibold text-primary-foreground disabled:opacity-50"
        >
          {pending ? "Please wait…" : isSignup ? "Create account →" : "Log in →"}
        </button>
      </form>

      <div className="flex items-center justify-between text-sm">
        {isSignup ? (
          <Link href="/login" className="font-semibold text-primary">
            Already have an account? Log in
          </Link>
        ) : (
          <Link href="/reset-password" className="font-semibold text-primary">
            Forgot password?
          </Link>
        )}
      </div>
      <p className="text-xs text-muted">
        Balances sync immediately upon signup. Household data is private
        to its members.
      </p>
    </main>
  );
}
