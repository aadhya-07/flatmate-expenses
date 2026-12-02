import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { verifyDevSession, DEV_SESSION_COOKIE } from "@/server/auth/dev-session";
import { isLocalDevEnabled, isSupabaseConfigured } from "@/server/mode";

/**
 * Route protection proxy (Next.js 16 convention: `proxy.ts`).
 *
 * Optimistic checks only — the docs warn against treating Proxy as
 * full session management. Server Components re-check the session
 * and household membership (and redirect to /onboarding when there
 * is no household), so a stale proxy decision can never leak data.
 *
 * - Supabase mode: refresh the session via @supabase/ssr and use
 *   getUser() for the redirect decision.
 * - Local-dev mode: the signed dev-session cookie decides.
 * - Neither configured: pass through — pages render the setup notice.
 */
const AUTH_PAGES = ["/login", "/signup", "/reset-password"];
const PROTECTED_PREFIXES = [
  "/home",
  "/expenses",
  "/bills",
  "/reports",
  "/history",
  "/settings",
  "/onboarding",
];

function isProtected(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Supabase mode: session refresh + auth redirects.
  if (isSupabaseConfigured()) {
    const response = NextResponse.next({ request });
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL as string,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options),
            );
          },
        },
      },
    );
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user && isProtected(pathname)) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      return NextResponse.redirect(url);
    }
    if (user && AUTH_PAGES.includes(pathname)) {
      const url = request.nextUrl.clone();
      url.pathname = "/home";
      return NextResponse.redirect(url);
    }
    return response;
  }

  // Local-dev mode: signed dev-session cookie decides.
  if (isLocalDevEnabled()) {
    let userId: string | null = null;
    try {
      userId = verifyDevSession(request.cookies.get(DEV_SESSION_COOKIE)?.value);
    } catch {
      userId = null;
    }
    if (!userId && isProtected(pathname)) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      return NextResponse.redirect(url);
    }
    if (userId && AUTH_PAGES.includes(pathname)) {
      const url = request.nextUrl.clone();
      url.pathname = "/home";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  // No backend configured — pass through; pages show the setup notice.
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|icons/.*|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
