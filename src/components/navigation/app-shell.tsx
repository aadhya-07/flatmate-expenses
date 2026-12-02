"use client";

/**
 * App shell (PRD §4): mobile-first 390px column, 5-tab bottom bar
 * (Home / Expenses / Bills / Reports / More) that becomes a left rail
 * on desktop (≥768px), and the 56px round "Add expense" FAB above
 * the tab bar. The FAB opens the Add Expense bottom sheet (dialog on
 * desktop) with the household's members, categories and groups.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  BarChart3,
  Home,
  MoreHorizontal,
  Plus,
  ReceiptText,
  Zap,
} from "lucide-react";
import { AddExpenseSheet } from "@/components/expenses/add-expense-sheet";
import { HouseholdRefresher } from "@/components/pwa/household-refresher";
import { getHouseholdSnapshotAction } from "@/server/actions/households";
import { cn } from "@/lib/utils";
import type { HouseholdData } from "@/server/data";

const TABS = [
  { href: "/home", label: "Home", icon: Home },
  { href: "/expenses", label: "Expenses", icon: ReceiptText },
  { href: "/bills", label: "Bills", icon: Zap },
  { href: "/reports", label: "Reports", icon: BarChart3 },
  { href: "/settings", label: "More", icon: MoreHorizontal },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/home") return pathname === "/home" || pathname === "/";
  if (href === "/settings") {
    return pathname.startsWith("/settings") || pathname.startsWith("/history");
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function AppShell({
  household,
  children,
}: {
  household: HouseholdData;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetLoading, setSheetLoading] = useState(false);
  // Fresh snapshot for the sheet: the layout's `household` prop can be
  // stale (client router cache) when a flatmate joins from another
  // device after this tab loaded — opening the sheet with it would
  // silently split among the wrong members. Fetch first, open after.
  const [sheetHousehold, setSheetHousehold] = useState<HouseholdData | null>(null);

  async function openSheet() {
    if (sheetLoading) return;
    setSheetLoading(true);
    try {
      const res = await getHouseholdSnapshotAction();
      if (res.ok && res.data) setSheetHousehold(res.data as HouseholdData);
    } finally {
      setSheetLoading(false);
      setSheetOpen(true);
    }
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[480px] md:max-w-[1120px]">
      <HouseholdRefresher />
      {/* Left rail — desktop only (PRD §4). */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-1 border-r border-border px-4 py-6 md:flex">
        <Link href="/home" className="mb-4 px-2">
          <p className="text-lg font-bold">Flatmate Expenses</p>
          <p className="text-xs text-muted">{household.name}</p>
        </Link>
        {TABS.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={isActive(pathname, href) ? "page" : undefined}
            className={cn(
              "flex min-h-11 items-center gap-3 rounded-lg px-4 py-3 text-sm font-semibold",
              isActive(pathname, href)
                ? "bg-primary-soft text-primary"
                : "text-foreground hover:bg-surface-muted",
            )}
          >
            <Icon className="size-5" />
            {label}
          </Link>
        ))}
        <button
          type="button"
          onClick={openSheet}
          disabled={sheetLoading}
          className="mt-4 flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-60"
        >
          <Plus className="size-4" /> {sheetLoading ? "Loading…" : "Add expense"}
        </button>
      </aside>

      {/* Centred column. */}
      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-[480px] px-4 pt-4 pb-32 md:pb-16">
          {children}
        </div>
      </main>

      {/* Floating "+" — Stitch 56px round FAB, above the tab bar.
          Dark: primary CTA glow (Shared Ledger Elevation). */}
      <button
        type="button"
        onClick={openSheet}
        disabled={sheetLoading}
        aria-label="Add expense"
        className="fixed right-4 bottom-24 z-40 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg hover:opacity-90 disabled:opacity-60 md:hidden dark:shadow-[0_0_20px_-4px_rgba(154,152,245,0.25)]"
      >
        <Plus className="size-6" />
      </button>

      {/* Bottom tab bar — mobile only, frosted glass (Stitch code.html:
          canvas-tinted bg at 85% + blur-xl, subtle top shadow). */}
      <nav
        aria-label="Main"
        className="glass-bar fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/85 shadow-[0_-2px_10px_rgba(0,0,0,0.03)] backdrop-blur-xl md:hidden dark:shadow-[0_-4px_24px_rgba(0,0,0,0.25)]"
      >
        <div className="mx-auto grid w-full max-w-[480px] grid-cols-5">
          {TABS.map(({ href, label, icon: Icon }) => {
            const active = isActive(pathname, href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px]",
                  active ? "font-bold text-primary" : "text-muted",
                )}
              >
                <Icon className="size-5" fill={active ? "currentColor" : "none"} />
                {label}
              </Link>
            );
          })}
        </div>
      </nav>

      <AddExpenseSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        household={sheetHousehold ?? household}
        initialExpense={null}
      />
    </div>
  );
}
