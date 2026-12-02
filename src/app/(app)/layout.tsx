import { redirect } from "next/navigation";
import { AppShell } from "@/components/navigation/app-shell";
import { SetupNotice } from "@/components/shared/setup-notice";
import { getSessionUser } from "@/server/auth/session";
import { getHouseholdData } from "@/server/data";
import { getBackendMode } from "@/server/mode";

// Reads the session cookie at request time: cannot be prerendered into
// the static shell under Cache Components (see Next.js auth guide).
export const instant = false;

/**
 * App layout: requires a signed-in user AND an active household.
 * Without a household the user belongs in /onboarding; without a
 * backend at all they get the setup notice (no redirect loop).
 */
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (getBackendMode() === "none") return <SetupNotice />;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const household = await getHouseholdData(user.id);
  if (!household) redirect("/onboarding");
  return <AppShell household={household}>{children}</AppShell>;
}
