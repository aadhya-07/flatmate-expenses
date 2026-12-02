"use client";

/**
 * PWA shell helpers (Phase 10, ARCH §12).
 *
 * - ServiceWorkerRegister: registers /sw.js once. The worker caches
 *   the static shell only; it never caches authenticated data.
 * - OfflineBanner: listens to online/offline events and shows the
 *   "Reconnect to view household data" state. There is no offline
 *   expense sync in v1 (PRD §8), so the banner says so.
 */
import { useEffect, useState } from "react";

export function ServiceWorkerRegister() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Registration failing (e.g. insecure context) must not break
      // the app — the offline shell is a progressive enhancement.
    });
  }, []);
  return null;
}

export function OfflineBanner() {
  // Client-only render, synced on mount: `navigator.onLine` can be
  // transiently false while the browser is still starting up, and an
  // initializer-only read would leave a stuck banner. The mount sync
  // corrects that, and the listeners keep it live afterwards.
  const [mounted, setMounted] = useState(false);
  const [offline, setOffline] = useState(false);
  /* eslint-disable react-hooks/set-state-in-effect -- The mount sync
   * corrects a stale initial value (navigator.onLine can be
   * transiently false while the browser starts up); it runs once. */
  useEffect(() => {
    setMounted(true);
    setOffline(!navigator.onLine);
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */
  if (!mounted || !offline) return null;
  return (
    <p
      role="status"
      aria-live="polite"
      className="sticky top-0 z-[60] bg-warning-bg px-4 py-2 text-center text-sm font-semibold text-warning"
    >
      You&rsquo;re offline — reconnect to view household data. New expenses can&rsquo;t be
      saved while offline.
    </p>
  );
}
