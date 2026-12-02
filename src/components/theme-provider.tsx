"use client";

/**
 * Theme + glass preferences (PRD §4, §5.9; Stitch Settings–Appearance).
 * Theme: System / Light / Dark — applied as the `.dark` class on
 * <html> (Tailwind dark variant is class-based, see globals.css).
 * Glass: Full / Balanced / Off — stored for Phase 10; the class is
 * applied now so bottom sheets / tab bar can read it later.
 * Stored in localStorage; the inline script in layout.tsx applies
 * the saved theme before first paint to avoid a flash.
 */
import { createContext, useContext, useEffect, useState } from "react";

export type ThemeMode = "system" | "light" | "dark";
export type GlassMode = "full" | "balanced" | "off";

interface ThemeState {
  theme: ThemeMode;
  glass: GlassMode;
  setTheme: (t: ThemeMode) => void;
  setGlass: (g: GlassMode) => void;
}

const ThemeContext = createContext<ThemeState>({
  theme: "system",
  glass: "balanced",
  setTheme: () => undefined,
  setGlass: () => undefined,
});

export function useTheme(): ThemeState {
  return useContext(ThemeContext);
}

function resolveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "light") return "light";
  if (mode === "dark") return "dark";
  if (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  // Lazy initialisers read localStorage during render (client only) —
  // the boot script in layout.tsx already applied the class pre-paint.
  const [theme, setThemeState] = useState<ThemeMode>(() =>
    typeof window === "undefined"
      ? "system"
      : ((localStorage.getItem("fe-theme") as ThemeMode | null) ?? "system"),
  );
  const [glass, setGlassState] = useState<GlassMode>(() =>
    typeof window === "undefined"
      ? "balanced"
      : ((localStorage.getItem("fe-glass") as GlassMode | null) ?? "balanced"),
  );

  useEffect(() => {
    applyTheme(theme);
    applyGlass(glass);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if ((localStorage.getItem("fe-theme") ?? "system") === "system") applyTheme("system");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyTheme(mode: ThemeMode) {
    document.documentElement.classList.toggle("dark", resolveTheme(mode) === "dark");
  }

  function applyGlass(mode: GlassMode) {
    // BUILD_PLAN Phase 10: glass effects auto-off on reduced
    // transparency (or high contrast) — the frosted tab bar becomes
    // solid via the html[data-glass="off"] rule in globals.css.
    const reduced =
      typeof window !== "undefined" &&
      (window.matchMedia("(prefers-reduced-transparency: reduce)").matches ||
        window.matchMedia("(prefers-contrast: more)").matches);
    document.documentElement.dataset.glass = reduced ? "off" : mode;
  }

  function setTheme(t: ThemeMode) {
    setThemeState(t);
    localStorage.setItem("fe-theme", t);
    applyTheme(t);
  }

  function setGlass(g: GlassMode) {
    setGlassState(g);
    localStorage.setItem("fe-glass", g);
    applyGlass(g);
  }

  return (
    <ThemeContext.Provider value={{ theme, glass, setTheme, setGlass }}>
      {children}
    </ThemeContext.Provider>
  );
}

/** Inline head script (layout.tsx) — applies the saved theme pre-paint. */
export const THEME_BOOT_SCRIPT = `(function(){try{var t=localStorage.getItem("fe-theme")||"system";var d=t==="dark"||(t==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);var r=window.matchMedia("(prefers-reduced-transparency: reduce)").matches||window.matchMedia("(prefers-contrast: more)").matches;document.documentElement.dataset.glass=r?"off":(localStorage.getItem("fe-glass")||"balanced");}catch(e){}})();`;
