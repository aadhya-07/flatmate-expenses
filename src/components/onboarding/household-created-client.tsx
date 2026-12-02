"use client";

/**
 * Household Created — Stitch celebration screen.
 * The invite code is shown once (only its hash is stored), with
 * Copy / Share actions and the next steps. No QR artwork yet — the
 * share link carries the same code.
 */
import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, Copy, Share2 } from "lucide-react";

export function HouseholdCreatedClient({
  code,
  name,
}: {
  code: string;
  name: string;
}) {
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState(false);

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  async function share() {
    const text = `Join my household "${name}" on Flatmate Expenses with code ${code}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: "Flatmate Expenses", text });
        setShared(true);
      } catch {
        /* user cancelled the share sheet */
      }
    } else {
      await copyCode();
      setShared(true);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col items-center gap-6 px-6 py-10 text-center">
      <CheckCircle2 className="size-14 text-owed" aria-hidden />
      <header>
        <p className="text-xs font-semibold tracking-[0.2em] text-owed uppercase">
          Household created
        </p>
        <h1 className="mt-2 text-3xl font-bold">
          {name ? `${name} is ready!` : "Your household is ready!"}
        </h1>
        <p className="mt-1 text-muted">
          Household created successfully. Bring your flatmates on board to
          start splitting bills and expenses.
        </p>
      </header>

      <section className="w-full rounded-card border border-border bg-surface p-5">
        <p className="text-xs font-semibold tracking-wide text-muted uppercase">
          Household invite code · valid 7 days
        </p>
        <p className="mt-2 text-4xl font-bold tracking-[0.3em] tabular-nums">
          {code}
        </p>
        <p className="mt-1 text-sm text-muted">One-click join via the Flatmate app.</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={copyCode}
            className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-surface px-4 text-sm font-semibold"
          >
            <Copy className="size-4" /> {copied ? "Copied!" : "Copy code"}
          </button>
          <button
            type="button"
            onClick={share}
            className="flex min-h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground"
          >
            <Share2 className="size-4" /> {shared ? "Shared!" : "Share link"}
          </button>
        </div>
      </section>

      <section className="w-full rounded-card border border-border bg-surface p-5 text-left">
        <h2 className="font-bold">Next steps</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted">
          <li>
            Share the invite code so you aren&rsquo;t the only one logged in.
          </li>
          <li>
            Add recurring bills — Wi-Fi, rent and maid charges will split
            automatically on the 1st.
          </li>
        </ol>
      </section>

      <Link
        href="/home"
        className="min-h-12 w-full rounded-lg bg-primary py-3 text-center text-base font-semibold text-primary-foreground"
      >
        Go to Household Dashboard →
      </Link>
      <Link href="/home" className="text-sm font-semibold text-primary">
        Add initial bills later
      </Link>
    </main>
  );
}
