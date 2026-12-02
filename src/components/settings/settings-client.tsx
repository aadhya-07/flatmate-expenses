"use client";

/**
 * Settings interactions (Phase 4): profile form, invite regeneration,
 * saved-group deletion, appearance (theme/glass), leave household.
 * Each piece is small and calls one server action directly.
 */
import { useActionState, useState } from "react";
import { Copy, RefreshCw } from "lucide-react";
import { useTheme, type GlassMode, type ThemeMode } from "@/components/theme-provider";
import { formatPaiseAsInr } from "@/lib/money";
import { cn } from "@/lib/utils";
import { updateProfileAction, type ActionResult } from "@/server/actions/households";
import {
  deleteGroupAction,
  leaveHouseholdAction,
  regenerateInviteAction,
} from "@/server/actions/households";
import type { ParticipantGroupRow } from "@/server/data";

export function ProfileForm({
  displayName,
  upiId,
}: {
  displayName: string;
  upiId: string | null;
}) {
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(
    updateProfileAction,
    null,
  );
  return (
    <form action={action} className="space-y-3">
      {state?.ok && (
        <p role="status" className="rounded-xl bg-surface-muted px-4 py-3 text-sm">
          Profile saved.
        </p>
      )}
      {state && !state.ok && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {state.error}
        </p>
      )}
      <div>
        <label htmlFor="profile-name" className="text-xs font-semibold tracking-wide text-muted uppercase">
          Display name
        </label>
        <input
          id="profile-name"
          name="displayName"
          defaultValue={displayName}
          maxLength={50}
          className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
        />
        {state?.ok === false && state.fieldErrors?.displayName && (
          <p className="mt-1 text-sm text-owe">{state.fieldErrors.displayName}</p>
        )}
      </div>
      <div>
        <label htmlFor="profile-upi" className="text-xs font-semibold tracking-wide text-muted uppercase">
          UPI ID <span className="font-normal normal-case">(optional)</span>
        </label>
        <input
          id="profile-upi"
          name="upiId"
          defaultValue={upiId ?? ""}
          placeholder="name@okhdfcbank"
          className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
        />
        {state?.ok === false && state.fieldErrors?.upiId && (
          <p className="mt-1 text-sm text-owe">{state.fieldErrors.upiId}</p>
        )}
        <p className="mt-1 text-xs text-muted">
          Used only to build a “Pay with UPI” link. Opening it never records a payment.
        </p>
      </div>
      <button
        type="submit"
        disabled={pending}
        className="min-h-11 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50"
      >
        {pending ? "Saving…" : "Save profile"}
      </button>
    </form>
  );
}

export function RegenerateInviteButton() {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  async function regenerate() {
    setBusy(true);
    setError(null);
    const result = await regenerateInviteAction();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const data = result.data as { inviteCode: string } | undefined;
    setCode(data?.inviteCode ?? null);
  }

  return (
    <div className="space-y-2">
      <p className="text-sm text-muted">
        Only the hash of the current code is stored, so it can&rsquo;t be
        shown again. Generating a new code invalidates the old one.
      </p>
      <button
        type="button"
        onClick={regenerate}
        disabled={busy}
        className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-surface px-4 text-sm font-semibold disabled:opacity-50"
      >
        <RefreshCw className="size-4" /> {busy ? "Generating…" : "Generate new code"}
      </button>
      {error && <p role="alert" className="text-sm text-owe">{error}</p>}
      {code && (
        <p className="flex items-center gap-2 rounded-xl bg-surface-muted px-4 py-3">
          <span className="text-xl font-bold tracking-[0.3em] tabular-nums">{code}</span>
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
            className="flex min-h-9 items-center gap-1 rounded-lg border border-border px-3 text-xs font-semibold"
          >
            <Copy className="size-3.5" /> {copied ? "Copied!" : "Copy"}
          </button>
        </p>
      )}
    </div>
  );
}

export function LeaveHouseholdButton({ householdName }: { householdName: string }) {
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function leave() {
    setBusy(true);
    try {
      await leaveHouseholdAction();
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : "Could not leave the household.");
    }
  }

  if (!armed) {
    return (
      <button
        type="button"
        onClick={() => setArmed(true)}
        className="min-h-11 rounded-lg border border-danger px-5 text-sm font-semibold text-danger"
      >
        Leave household
      </button>
    );
  }
  return (
    <div className="space-y-2 rounded-xl border border-danger/40 bg-warning-bg p-4">
      <p className="text-sm">
        Leaving <strong>{householdName}</strong> marks you inactive from
        today. Your history and any outstanding balance stay visible and
        can still be settled — nothing is erased.
      </p>
      {error && <p role="alert" className="text-sm text-owe">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={leave}
          disabled={busy}
          className="min-h-11 rounded-lg bg-danger px-5 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy ? "Leaving…" : "Yes, leave"}
        </button>
        <button
          type="button"
          onClick={() => setArmed(false)}
          className="min-h-11 rounded-lg border border-border px-5 text-sm font-semibold"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export function GroupsList({ groups }: { groups: ParticipantGroupRow[] }) {
  const [error, setError] = useState<string | null>(null);
  if (groups.length === 0) {
    return <p className="text-sm text-muted">No saved groups yet — save one from the Add Expense sheet.</p>;
  }
  return (
    <div className="space-y-2">
      {error && <p role="alert" className="text-sm text-owe">{error}</p>}
      {groups.map((g) => (
        <div key={g.id} className="flex items-center justify-between gap-2 rounded-card border border-border bg-surface px-4 py-3 text-sm">
          <span>
            <span className="font-semibold">{g.name}</span>
            <span className="block text-xs text-muted">
              {g.memberIds.length} member{g.memberIds.length === 1 ? "" : "s"}
            </span>
          </span>
          <button
            type="button"
            onClick={async () => {
              const result = await deleteGroupAction(g.id);
              if (!result.ok) setError(result.error);
            }}
            className="min-h-9 rounded-lg border border-border px-3 text-xs font-semibold text-owe"
          >
            Delete
          </button>
        </div>
      ))}
      <p className="text-xs text-muted">
        Deleting a group never changes expenses or recurring bills already saved with it.
      </p>
    </div>
  );
}

function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div>
      <p className="text-xs font-semibold tracking-wide text-muted uppercase">{label}</p>
      <div className="mt-2 grid grid-cols-3 rounded-xl bg-surface-muted p-1">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            aria-pressed={value === o.value}
            className={cn(
              "min-h-11 rounded-lg text-sm font-semibold",
              value === o.value ? "bg-primary text-primary-foreground" : "text-foreground",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AppearanceSettings() {
  const { theme, glass, setTheme, setGlass } = useTheme();
  return (
    <div className="space-y-4">
      <Segmented<ThemeMode>
        label="Theme"
        value={theme}
        onChange={setTheme}
        options={[
          { value: "system", label: "System" },
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
      />
      <Segmented<GlassMode>
        label="Glass effects"
        value={glass}
        onChange={setGlass}
        options={[
          { value: "full", label: "Full" },
          { value: "balanced", label: "Balanced" },
          { value: "off", label: "Off" },
        ]}
      />
      <p className="text-xs text-muted">
        Glass effects turn off automatically when the OS requests reduced
        transparency or higher contrast.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Phase 8 — categories + budgets                                      */
/* ------------------------------------------------------------------ */

import {
  archiveCategoryAction,
  createCategoryAction,
  renameCategoryAction,
  reorderCategoriesAction,
  upsertBudgetAction,
  type ConfigActionResult,
} from "@/server/actions/categories";
import type { BudgetRow, CategoryRow } from "@/server/data";

type CategoryWithArchived = CategoryRow & { archivedAt: string | null };

export function CategoriesManager({
  categories,
}: {
  categories: CategoryWithArchived[];
}) {
  const [state, action, pending] = useActionState<ConfigActionResult | null, FormData>(
    createCategoryAction,
    null,
  );
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function move(id: string, direction: -1 | 1) {
    const active = categories.filter((c) => !c.archivedAt);
    const idx = active.findIndex((c) => c.id === id);
    const target = idx + direction;
    if (idx < 0 || target < 0 || target >= active.length) return;
    const next = [...active];
    [next[idx], next[target]] = [next[target], next[idx]];
    setBusyId(id);
    const res = await reorderCategoriesAction(next.map((c) => c.id));
    setBusyId(null);
    if (!res.ok) setError(res.error);
  }

  return (
    <div className="space-y-3">
      {error && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {error}
        </p>
      )}
      <form action={action} className="flex gap-2">
        <label htmlFor="new-category" className="sr-only">
          New category name
        </label>
        <input
          id="new-category"
          name="name"
          maxLength={40}
          placeholder="New category"
          required
          className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
        />
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 shrink-0 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50"
        >
          {pending ? "Adding…" : "Add"}
        </button>
      </form>
      {state && !state.ok && (
        <p role="alert" className="text-sm text-owe">{state.error}</p>
      )}
      <ul className="space-y-2">
        {categories.map((c, i) => (
          <li
            key={c.id}
            className="flex items-center justify-between gap-2 rounded-card border border-border bg-surface px-4 py-3 text-sm"
          >
            {renamingId === c.id ? (
              <form
                className="flex flex-1 gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const fd = new FormData();
                  fd.set("name", renameValue);
                  const res = await renameCategoryAction(c.id, null, fd);
                  if (!res.ok) setError(res.error);
                  else setRenamingId(null);
                }}
              >
                <input
                  aria-label="Category name"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  maxLength={40}
                  required
                  className="min-w-0 flex-1 rounded-lg border border-border px-2 py-1.5 outline-none focus:border-primary"
                />
                <button type="submit" className="min-h-9 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground">
                  Save
                </button>
              </form>
            ) : (
              <span className={cn(c.archivedAt ? "text-muted line-through" : "font-semibold")}>
                {c.name}
                {c.archivedAt && <span className="ml-2 text-xs no-underline">Archived</span>}
              </span>
            )}
            <span className="flex shrink-0 items-center gap-1">
              {!c.archivedAt && (
                <>
                  <button
                    type="button"
                    aria-label={`Move ${c.name} up`}
                    disabled={busyId === c.id || i === 0}
                    onClick={() => move(c.id, -1)}
                    className="flex size-9 items-center justify-center rounded-full border border-border disabled:opacity-40"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${c.name} down`}
                    disabled={busyId === c.id || i === categories.filter((x) => !x.archivedAt).length - 1}
                    onClick={() => move(c.id, 1)}
                    className="flex size-9 items-center justify-center rounded-full border border-border disabled:opacity-40"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRenamingId(c.id);
                      setRenameValue(c.name);
                    }}
                    className="min-h-9 rounded-lg border border-border px-3 text-xs font-semibold"
                  >
                    Rename
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={busyId === c.id}
                onClick={async () => {
                  setBusyId(c.id);
                  const res = await archiveCategoryAction(c.id, !c.archivedAt);
                  setBusyId(null);
                  if (!res.ok) setError(res.error);
                }}
                className="min-h-9 rounded-lg border border-border px-3 text-xs font-semibold text-owe disabled:opacity-50"
              >
                {c.archivedAt ? "Unarchive" : "Archive"}
              </button>
            </span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted">
        Archiving is blocked while an active recurring bill uses the category. Archived categories stay
        visible on historical records and reports, and are excluded from new expense pickers.
      </p>
    </div>
  );
}

export function BudgetsManager({
  categories,
  budgets,
  monthStart,
}: {
  categories: CategoryRow[];
  budgets: BudgetRow[];
  monthStart: string;
}) {
  const [state, action, pending] = useActionState<ConfigActionResult | null, FormData>(
    upsertBudgetAction,
    null,
  );
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? "");
  const [cap, setCap] = useState("");

  return (
    <div className="space-y-3">
      <form action={action} className="space-y-2">
        <input type="hidden" name="month" value={monthStart} />
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs">
            Category
            <select
              name="categoryId"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-3 text-sm outline-none focus:border-primary"
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs">
            Monthly cap (₹)
            <input
              name="cap"
              inputMode="decimal"
              value={cap}
              onChange={(e) => setCap(e.target.value)}
              placeholder="5000.00"
              required
              className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-3 text-sm tabular-nums outline-none focus:border-primary"
            />
          </label>
        </div>
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50"
        >
          {pending ? "Saving…" : "Set budget"}
        </button>
      </form>
      {state && !state.ok && (
        <p role="alert" className="text-sm text-owe">{state.error}</p>
      )}
      {state?.ok && (
        <p role="status" className="text-sm text-owed">Budget saved.</p>
      )}
      <ul className="space-y-2">
        {budgets.map((b) => (
          <li key={b.id} className="flex items-center justify-between gap-2 rounded-card border border-border bg-surface px-4 py-3 text-sm">
            <span className="font-semibold">{b.categoryName}</span>
            <span className="tabular-nums">
              Cap {formatPaiseAsInr(b.capPaise)} / month
            </span>
          </li>
        ))}
        {budgets.length === 0 && (
          <li className="text-sm text-muted">No caps set for this month yet.</li>
        )}
      </ul>
      <p className="text-xs text-muted">
        Bars turn amber at 80% of the cap and red above 100%. A cap of ₹0.00 means no spending allowed
        for that category this month.
      </p>
    </div>
  );
}
