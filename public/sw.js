/**
 * Flatmate Expenses service worker (Phase 10, PRD §7, ARCH §12).
 *
 * Caching policy — static shell only, NEVER authenticated data:
 * - Cache-first (with network refresh): versioned static assets
 *   (/_next/static/*), icons, manifest. These carry no household data.
 * - Navigations: network-first; when the network fails, serve a small
 *   offline page ("Reconnect to view household data"). The offline
 *   page is generated here, not cached from a response.
 * - Everything else (API routes, RSC payloads, server actions,
 *   receipt images, any other request): network-only, never cached
 *   and never served from cache.
 *
 * There is NO offline expense sync in v1 (PRD §8): the offline page
 * says so plainly, and the app banner says new expenses cannot be
 * saved while offline.
 */
const CACHE_NAME = "fe-shell-v1";
const OFFLINE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>You're offline — Flatmate Expenses</title>
<style>body{font-family:system-ui,sans-serif;background:#f7f6f3;color:#1b1c1a;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}main{max-width:420px;text-align:center}h1{font-size:20px}a{display:inline-block;margin-top:16px;padding:12px 24px;border-radius:999px;background:#4b47c9;color:#fff;text-decoration:none;font-weight:600}</style>
</head>
<body><main>
<h1>You're offline</h1>
<p>Reconnect to view household data. New expenses can't be saved while you're offline.</p>
<a href="/">Try again</a>
</main></body></html>`;

const PRECACHE = ["/icons/icon-192.png", "/icons/icon-512.png", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE))
      .catch(() => undefined),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isStaticAsset(url) {
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/manifest.webmanifest"
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Authenticated / dynamic data: never intercept, never cache.
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/_next/data/") ||
    request.headers.has("RSC") ||
    request.headers.has("Next-Action")
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(OFFLINE_HTML, {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      ),
    );
    return;
  }

  if (isStaticAsset(url)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request)),
    );
  }
  // Everything else: network-only (no respondWith).
});
