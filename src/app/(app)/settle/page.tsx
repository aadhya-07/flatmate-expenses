import { getSessionUser } from "@/server/auth/session";
import { getBalances, getHouseholdData, listSettlements } from "@/server/data";
import { SettleClient } from "@/components/settlements/settle-client";

// Reads the session + household data at request time: cannot be
// prerendered into the static shell under Cache Components.
export const instant = false;

export default async function Page() {
  const user = await getSessionUser();
  if (!user) return null; // (app) layout already redirects.
  const household = await getHouseholdData(user.id);
  if (!household) return null;

  let data: Awaited<ReturnType<typeof getBalances>> & {
    settlements: Awaited<ReturnType<typeof listSettlements>>;
  } | null = null;
  let loadError: string | null = null;
  try {
    const [balancesData, settlements] = await Promise.all([
      getBalances(household.householdId),
      listSettlements(household.householdId, { includeDeleted: true }),
    ]);
    data = { ...balancesData, settlements };
  } catch (e) {
    loadError = e instanceof Error ? e.message : "Something went wrong.";
  }

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-bold">Settle up</h1>
        <p className="text-sm text-muted">{household.name} · Balance</p>
      </header>
      {data ? (
        <SettleClient
          household={household}
          balances={data.balances}
          suggestions={data.suggestions}
          settlements={data.settlements}
          myUpiId={user.upiId}
        />
      ) : (
        <div className="rounded-card border border-border bg-surface p-5">
          <h2 className="text-lg font-bold">Couldn&rsquo;t load Settle up</h2>
          <p className="mt-1 text-sm text-muted">{loadError}</p>
        </div>
      )}
    </div>
  );
}
