"use client";

/**
 * Onboarding — Stitch style (DECISIONS.md #1).
 * Step 1 of 2: Create a household, or join with an 8-character code
 * (auto-uppercase, spaces stripped). The v1 rule underneath stays
 * one active household per user; the Stitch footnote about switching
 * households is not implemented in v1.
 */
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  createHouseholdAction,
  joinHouseholdAction,
  type ActionResult,
} from "@/server/actions/households";
import { normalizeInviteCode } from "@/lib/validation";

export function OnboardingClient({ displayName }: { displayName: string }) {
  const router = useRouter();
  const [createState, createAction, createPending] = useActionState<
    ActionResult | null,
    FormData
  >(createHouseholdAction, null);
  const [joinState, joinAction, joinPending] = useActionState<
    ActionResult | null,
    FormData
  >(joinHouseholdAction, null);
  const [code, setCode] = useState("");

  // Create navigates server-side: the action redirects to
  // /onboarding/created with the code (a client-side push after
  // revalidation races the onboarding page's own redirect to /home).
  useEffect(() => {
    if (joinState?.ok) router.push("/home");
  }, [joinState, router]);

  const tiles = Array.from({ length: 8 }, (_, i) => code[i] ?? "");

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col gap-6 px-6 py-10">
      <header>
        <p className="text-xs font-semibold tracking-[0.2em] text-muted uppercase">
          Step 1 of 2
        </p>
        <h1 className="mt-2 text-3xl font-bold">Welcome, {displayName} 👋</h1>
        <p className="mt-1 text-muted">
          How are you setting up Flatmate Expenses? Join your flatmates or
          start a brand new shared ledger for your home.
        </p>
      </header>

      {/* Create */}
      <section className="rounded-card border border-border bg-surface p-5">
        <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
          New home
        </p>
        <h2 className="mt-1 text-xl font-bold">Create a household</h2>
        <p className="mt-1 text-sm text-muted">
          Start a fresh notebook for your flat, invite roommates, and set
          up your currency and bills. Instant invite link · Custom splits ·
          Recurring bills.
        </p>
        {createState && !createState.ok && (
          <p role="alert" className="mt-3 rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
            {createState.error}
          </p>
        )}
        <form action={createAction} className="mt-4 space-y-3">
          <div>
            <label htmlFor="household-name" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Household name
            </label>
            <input
              id="household-name"
              name="name"
              maxLength={60}
              placeholder="Flat 4B"
              className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
            />
            {createState?.ok === false && createState.fieldErrors?.name && (
              <p className="mt-1 text-sm text-owe">{createState.fieldErrors.name}</p>
            )}
          </div>
          <button
            type="submit"
            disabled={createPending}
            className="min-h-12 w-full rounded-lg bg-primary py-3 text-base font-semibold text-primary-foreground disabled:opacity-50"
          >
            {createPending ? "Creating…" : "Create new household →"}
          </button>
        </form>
      </section>

      <p className="text-center text-xs font-semibold tracking-[0.2em] text-muted uppercase">
        — or join an existing flat —
      </p>

      {/* Join */}
      <section className="rounded-card border border-border bg-surface p-5">
        <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
          Have an invite?
        </p>
        <h2 className="mt-1 text-xl font-bold">Join existing household</h2>
        <p className="mt-1 text-sm text-muted">
          Enter the 8-character household code shared by your flatmate.
        </p>
        {joinState && !joinState.ok && (
          <p role="alert" className="mt-3 rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
            {joinState.error}
          </p>
        )}
        <form action={joinAction} className="mt-4 space-y-3">
          <div>
            <label htmlFor="household-code" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Household code
            </label>
            <input
              id="household-code"
              name="code"
              value={code}
              maxLength={8}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              onChange={(e) => setCode(normalizeInviteCode(e.target.value))}
              placeholder="FLAT4B8X"
              aria-describedby="code-tiles"
              className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-center text-xl font-bold tracking-[0.5em] uppercase outline-none focus:border-primary"
            />
            <div id="code-tiles" className="mt-3 flex justify-center gap-1.5" aria-hidden>
              {tiles.map((ch, i) => (
                <span
                  key={i}
                  className="flex size-9 items-center justify-center rounded-lg border border-border bg-surface-muted text-base font-bold"
                >
                  {ch}
                </span>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted">
              Ask any active flatmate for the code from their household settings.
            </p>
          </div>
          <button
            type="submit"
            disabled={joinPending || code.length !== 8}
            className="min-h-12 w-full rounded-lg bg-primary py-3 text-base font-semibold text-primary-foreground disabled:opacity-50"
          >
            {joinPending ? "Joining…" : "Join household →"}
          </button>
        </form>
      </section>

      <p className="text-center text-xs text-muted">
        One active household per person in this version.
      </p>
    </main>
  );
}
