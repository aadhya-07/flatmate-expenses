import { redirect } from "next/navigation";
import { HouseholdCreatedClient } from "@/components/onboarding/household-created-client";
import { getSessionUser } from "@/server/auth/session";

// Reads the session cookie at request time: cannot be prerendered into
// the static shell under Cache Components (see Next.js auth guide).
export const instant = false;

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ code?: string; name?: string }>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const params = await searchParams;
  const code = params.code ?? "";
  if (!code) redirect("/onboarding");
  return <HouseholdCreatedClient code={code} name={params.name ?? ""} />;
}
