import { Avatar } from "@/components/shared/avatar";
import {
  AppearanceSettings,
  BudgetsManager,
  CategoriesManager,
  GroupsList,
  LeaveHouseholdButton,
  ProfileForm,
  RegenerateInviteButton,
} from "@/components/settings/settings-client";
import { logoutAction } from "@/server/actions/auth";
import { monthStartIST, todayIST } from "@/lib/dates";
import { getSessionUser } from "@/server/auth/session";
import { getBudgets, getCategoriesAll, getHouseholdData } from "@/server/data";

// Reads the session + household data at request time: cannot be
// prerendered into the static shell under Cache Components
// (see Next.js auth guide).
export const instant = false;

export default async function Page() {
  const user = await getSessionUser();
  if (!user) return null;
  const household = await getHouseholdData(user.id);
  if (!household) return null;
  const monthStart = monthStartIST(todayIST());
  const [categoriesAll, budgets] = await Promise.all([
    getCategoriesAll(household.householdId),
    getBudgets(household.householdId, monthStart),
  ]);

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-bold">More</h1>
        <p className="text-sm text-muted">{household.name}</p>
      </header>

      {/* Household */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="text-lg font-bold">Household</h2>
        <p className="text-sm text-muted">
          {household.name} · Shared household notebook
        </p>
        <ul className="mt-3 space-y-2">
          {household.members.map((m, i) => (
            <li key={m.id} className="flex items-center gap-3 text-sm">
              <Avatar name={m.displayName} tone={i} size="sm" />
              <span className="flex-1 font-semibold">
                {m.displayName}
                {m.id === household.myMemberId ? " (you)" : ""}
              </span>
              <span className="text-muted">
                Joined {new Date(m.joinedAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}
                {m.status === "inactive"
                  ? ` · Left ${m.leftAt ? new Date(m.leftAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }) : ""}`
                  : " · Active"}
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-4 border-t border-border pt-4">
          <h3 className="font-semibold">Invite code</h3>
          <div className="mt-2">
            <RegenerateInviteButton />
          </div>
        </div>
      </section>

      {/* Profile */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="text-lg font-bold">Profile</h2>
        <p className="text-sm text-muted">{user.email}</p>
        <div className="mt-3">
          <ProfileForm displayName={user.displayName} upiId={user.upiId} />
        </div>
      </section>

      {/* Saved groups */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="text-lg font-bold">Participant groups</h2>
        <div className="mt-3">
          <GroupsList groups={household.groups} />
        </div>
      </section>

      {/* Appearance */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="text-lg font-bold">Appearance</h2>
        <div className="mt-3">
          <AppearanceSettings />
        </div>
      </section>

      {/* Preferences */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="text-lg font-bold">Preferences</h2>
        <ul className="mt-2 space-y-1 text-sm text-muted">
          <li>Currency &amp; format — INR (₹1,23,456.50)</li>
          <li>Default split — Equal among active members</li>
          <li>Bill reminders — On · 3 days before due</li>
        </ul>
      </section>

      {/* Categories */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="text-lg font-bold">Categories</h2>
        <div className="mt-3">
          <CategoriesManager categories={categoriesAll} />
        </div>
      </section>

      {/* Budgets */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="text-lg font-bold">Budgets</h2>
        <p className="text-sm text-muted">Monthly caps for the current month.</p>
        <div className="mt-3">
          <BudgetsManager
            categories={household.categories}
            budgets={budgets}
            monthStart={monthStart}
          />
        </div>
      </section>

      {/* Leave + sign out */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="text-lg font-bold">Membership</h2>
        <div className="mt-3 space-y-3">
          <LeaveHouseholdButton householdName={household.name} />
          <form action={logoutAction}>
            <button
              type="submit"
              className="min-h-11 rounded-lg border border-border px-5 text-sm font-semibold"
            >
              Sign out
            </button>
          </form>
        </div>
        <p className="mt-4 text-xs text-muted">
          Flatmate Expenses v1 · {household.name} build
        </p>
      </section>
    </div>
  );
}
