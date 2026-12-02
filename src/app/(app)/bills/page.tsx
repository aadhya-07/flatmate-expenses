import { BillsClient } from "@/components/bills/bills-client";
import { monthStartIST, todayIST } from "@/lib/dates";
import { getSessionUser } from "@/server/auth/session";
import {
  ensureDrafts,
  getHouseholdData,
  listInstances,
  listTemplates,
} from "@/server/data";

// Reads the session + household data at request time: cannot be
// prerendered into the static shell under Cache Components.
export const instant = false;

function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default async function Page() {
  const user = await getSessionUser();
  if (!user) return null; // (app) layout already redirects.
  const household = await getHouseholdData(user.id);
  if (!household) return null;

  const monthStart = monthStartIST(todayIST());
  const monthKey = monthStart.slice(0, 7);

  let data: {
    instances: Awaited<ReturnType<typeof listInstances>>;
    templates: Awaited<ReturnType<typeof listTemplates>>;
  } | null = null;
  let loadError: string | null = null;
  try {
    // On-demand idempotent draft generation (DECISIONS.md): two
    // members opening Bills at month start still get one draft each.
    await ensureDrafts(user.id, household.householdId, monthStart);
    const [instances, templates] = await Promise.all([
      listInstances(household.householdId, monthStart),
      listTemplates(household.householdId),
    ]);
    data = { instances, templates };
  } catch (e) {
    loadError = e instanceof Error ? e.message : "Something went wrong.";
  }

  return (
    <div className="space-y-4">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Bills</h1>
          <p className="text-sm text-muted">{household.name} · Recurring bills</p>
        </div>
        <span className="rounded-full bg-surface-muted px-3 py-1 text-xs font-semibold">
          {data ? `${data.templates.filter((t) => t.active).length} active` : ""}
        </span>
      </header>
      {data ? (
        <BillsClient
          household={household}
          instances={data.instances}
          templates={data.templates}
          monthLabel={monthLabel(monthKey)}
        />
      ) : (
        <div className="rounded-card border border-border bg-surface p-5">
          <h2 className="text-lg font-bold">Couldn&rsquo;t load Bills</h2>
          <p className="mt-1 text-sm text-muted">{loadError}</p>
        </div>
      )}
    </div>
  );
}
