"use client";

/**
 * Household refresher (Phase 10 realtime, ARCH §11).
 *
 * Realtime is a notification mechanism; the database stays the source
 * of truth. This client polls the cheap /api/household/version hash
 * and calls router.refresh() only when it moves — so a change made on
 * another device (or in another tab) appears without a manual refresh.
 * It also refetches on window focus and on reconnect. The poll
 * interval defaults to 20s and can be shortened with
 * NEXT_PUBLIC_HOUSEHOLD_POLL_MS (the E2E suite uses 5s).
 *
 * No optimistic financial updates: a mutation is only shown after the
 * server confirms it and the version moves.
 */
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

const POLL_MS = Math.max(
  5_000,
  Number(process.env.NEXT_PUBLIC_HOUSEHOLD_POLL_MS ?? 20_000) || 20_000,
);

export function HouseholdRefresher() {
  const router = useRouter();
  const lastVersion = useRef<string | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    let stopped = false;
    async function check() {
      if (stopped || inFlight.current || document.hidden) return;
      inFlight.current = true;
      try {
        const res = await fetch("/api/household/version", { cache: "no-store" });
        if (!res.ok) return;
        const { version } = (await res.json()) as { version?: string };
        if (!version) return;
        if (lastVersion.current === null) {
          lastVersion.current = version;
          return;
        }
        if (version !== lastVersion.current) {
          lastVersion.current = version;
          router.refresh();
        }
      } catch {
        // Offline or server hiccup — the next poll / focus retries.
      } finally {
        inFlight.current = false;
      }
    }
    void check();
    const timer = window.setInterval(check, POLL_MS);
    const onFocus = () => void check();
    const onOnline = () => void check();
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [router]);
  return null;
}
