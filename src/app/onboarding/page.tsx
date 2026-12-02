import { redirect } from "next/navigation";
import { OnboardingClient } from "@/components/onboarding/onboarding-client";
import { SetupNotice } from "@/components/shared/setup-notice";
import { getSessionUser } from "@/server/auth/session";
import { getActiveHousehold } from "@/server/data";
import { getBackendMode } from "@/server/mode";

// Reads the session cookie at request time: cannot be prerendered into
// the static shell under Cache Components (see Next.js auth guide).
export const instant = false;

export default async function Page() {
  if (getBackendMode() === "none") return <SetupNotice />;
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const household = await getActiveHousehold(user.id);
  if (household) redirect("/home");
  return <OnboardingClient displayName={user.displayName || "there"} />;
}
