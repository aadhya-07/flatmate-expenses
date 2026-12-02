"use client";

/**
 * Recurring bills (Phase 8, PRD §5.5; Stitch "Bills – Drafts &
 * Templates" + "Add Recurring Bill" sheet).
 *
 * This month's instances: Confirm (opens a prefilled form — payer
 * and amount editable, participants/split from the template snapshot),
 * Edit before confirming (amount/participants, template untouched),
 * Skip / Restore. Templates: create/edit with the same split methods
 * as expenses, active toggle (deactivating stops future drafts and
 * never changes existing instances). Draft generation is idempotent
 * — the page calls ensureDrafts on load via the server component.
 */
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { allocateShares } from "@/domains/splits";
import { formatPaiseAsInr, parseInrToPaise } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { SplitMethod } from "@/types";
import {
  confirmInstanceAction,
  createTemplateAction,
  restoreInstanceAction,
  skipInstanceAction,
  toggleTemplateAction,
  updateInstanceAction,
  updateTemplateAction,
} from "@/server/actions/recurring";
import type {
  HouseholdData,
  RecurringInstanceRow,
  RecurringTemplateRow,
} from "@/server/data";

const SPLIT_LABELS: Record<SplitMethod, string> = {
  equal_all: "Equal · everyone",
  equal_selected: "Equal · selected",
  custom_amounts: "Custom amounts",
  percentages: "Percentages",
};

const SPLIT_METHODS: Array<{ value: SplitMethod; label: string }> = [
  { value: "equal_all", label: "Equal" },
  { value: "equal_selected", label: "Selected" },
  { value: "custom_amounts", label: "Custom" },
  { value: "percentages", label: "Percent" },
];

interface ParticipantState {
  memberId: string;
  selected: boolean;
  /** Custom: rupees string. Percent: percent string (0–100). */
  input: string;
}

function initialParticipants(
  household: HouseholdData,
  selectedIds?: string[],
  inputs?: Array<{ memberId: string; inputValue: number | null }>,
  splitMethod?: SplitMethod,
): ParticipantState[] {
  return household.members
    .filter((m) => m.status === "active")
    .map((m) => {
      const input = inputs?.find((i) => i.memberId === m.id);
      let text = "";
      if (input?.inputValue != null && splitMethod === "custom_amounts") {
        text = (input.inputValue / 100).toFixed(2);
      } else if (input?.inputValue != null && splitMethod === "percentages") {
        text = String(input.inputValue / 100);
      }
      return {
        memberId: m.id,
        selected: selectedIds ? selectedIds.includes(m.id) : true,
        input: text,
      };
    });
}

function buildParticipantsJson(
  participants: ParticipantState[],
  splitMethod: SplitMethod,
): Array<{ memberId: string; allocationOrder: number; inputValue?: number }> {
  const selected = participants.filter((p) => p.selected);
  return selected.map((p, i) => {
    let inputValue: number | undefined;
    if (splitMethod === "custom_amounts") {
      inputValue = p.input.trim() === "" ? 0 : parseInrToPaise(p.input);
    } else if (splitMethod === "percentages") {
      inputValue = Math.round(Number(p.input || 0) * 100);
    }
    return { memberId: p.memberId, allocationOrder: i, inputValue };
  });
}

function SplitInputs({
  household,
  splitMethod,
  participants,
  setParticipants,
}: {
  household: HouseholdData;
  splitMethod: SplitMethod;
  participants: ParticipantState[];
  setParticipants: (p: ParticipantState[]) => void;
}) {
  const memberName = (id: string) =>
    household.members.find((m) => m.id === id)?.displayName ?? "Member";
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold tracking-wide text-muted uppercase">
        Split with ({participants.filter((p) => p.selected).length} active members)
      </p>
      {participants.map((p) => (
        <label key={p.memberId} className="flex items-center gap-3 rounded-card border border-border px-3 py-2 text-sm">
          <input
            type="checkbox"
            checked={p.selected}
            onChange={(e) =>
              setParticipants(
                participants.map((x) =>
                  x.memberId === p.memberId ? { ...x, selected: e.target.checked } : x,
                ),
              )
            }
            className="size-5 accent-[#4b47c9]"
          />
          <span className="flex-1 font-semibold">{memberName(p.memberId)}</span>
          {splitMethod === "custom_amounts" && p.selected && (
            <input
              aria-label={`Custom share for ${memberName(p.memberId)}`}
              inputMode="decimal"
              value={p.input}
              onChange={(e) =>
                setParticipants(
                  participants.map((x) =>
                    x.memberId === p.memberId ? { ...x, input: e.target.value } : x,
                  ),
                )
              }
              placeholder="0.00"
              className="w-24 rounded-lg border border-border px-2 py-1.5 text-right tabular-nums outline-none focus:border-primary"
            />
          )}
          {splitMethod === "percentages" && p.selected && (
            <span className="flex items-center gap-1">
              <input
                aria-label={`Percentage share for ${memberName(p.memberId)}`}
                inputMode="decimal"
                value={p.input}
                onChange={(e) =>
                  setParticipants(
                    participants.map((x) =>
                      x.memberId === p.memberId ? { ...x, input: e.target.value } : x,
                    ),
                  )
                }
                placeholder="0"
                className="w-16 rounded-lg border border-border px-2 py-1.5 text-right tabular-nums outline-none focus:border-primary"
              />
              <span className="text-muted">%</span>
            </span>
          )}
        </label>
      ))}
    </div>
  );
}

function TemplateForm({
  household,
  template,
  onDone,
  onCancel,
}: {
  household: HouseholdData;
  template: RecurringTemplateRow | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(template?.name ?? "");
  const [amount, setAmount] = useState(
    template ? (template.amountPaise / 100).toFixed(2) : "",
  );
  const [categoryId, setCategoryId] = useState(
    template?.categoryId ?? household.categories[0]?.id ?? "",
  );
  const [dueDay, setDueDay] = useState(template?.dueDay ?? 5);
  const [splitMethod, setSplitMethod] = useState<SplitMethod>(
    template?.splitMethod ?? "equal_all",
  );
  const [participants, setParticipants] = useState<ParticipantState[]>(() =>
    initialParticipants(
      household,
      template?.memberIds,
      template?.participantInputs,
      template?.splitMethod,
    ),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const preview = useMemo(() => {
    try {
      if (amount.trim() === "") return null;
      const paise = parseInrToPaise(amount);
      const parts = buildParticipantsJson(participants, splitMethod);
      if (parts.length === 0) return null;
      return allocateShares(paise, splitMethod, parts);
    } catch {
      return null;
    }
  }, [amount, participants, splitMethod]);
  const memberName = (id: string) =>
    household.members.find((m) => m.id === id)?.displayName ?? "Member";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const formData = new FormData();
    formData.set("name", name);
    formData.set("amount", amount);
    formData.set("categoryId", categoryId);
    formData.set("dueDay", String(dueDay));
    formData.set("splitMethod", splitMethod);
    formData.set(
      "participants",
      JSON.stringify(buildParticipantsJson(participants, splitMethod)),
    );
    const res = template
      ? await updateTemplateAction(template.id, null, formData)
      : await createTemplateAction(null, formData);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onDone();
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-card border border-border bg-surface p-5">
      <h3 className="font-bold">{template ? "Edit recurring bill" : "Add recurring bill"}</h3>
      <p className="text-xs text-muted">Automated monthly shared expense — a draft is generated on the 1st.</p>
      {error && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {error}
        </p>
      )}
      <div>
        <label htmlFor="bill-name" className="text-xs font-semibold tracking-wide text-muted uppercase">
          Bill name
        </label>
        <input
          id="bill-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
          required
          placeholder="Airtel Wi-Fi & Fiber"
          className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="bill-amount" className="text-xs font-semibold tracking-wide text-muted uppercase">
            Amount
          </label>
          <input
            id="bill-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="999.00"
            required
            className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base tabular-nums outline-none focus:border-primary"
          />
        </div>
        <div>
          <label htmlFor="bill-due" className="text-xs font-semibold tracking-wide text-muted uppercase">
            Due day (1–28)
          </label>
          <select
            id="bill-due"
            value={dueDay}
            onChange={(e) => setDueDay(Number(e.target.value))}
            className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-3 text-base outline-none focus:border-primary"
          >
            {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
              <option key={d} value={d}>
                {d}th of each month
              </option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="bill-category" className="text-xs font-semibold tracking-wide text-muted uppercase">
          Category
        </label>
        <select
          id="bill-category"
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-3 text-base outline-none focus:border-primary"
        >
          {household.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <p className="text-xs font-semibold tracking-wide text-muted uppercase">Split method</p>
        <div className="mt-2 grid grid-cols-4 gap-1 rounded-xl bg-surface-muted p-1">
          {SPLIT_METHODS.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => setSplitMethod(m.value)}
              aria-pressed={splitMethod === m.value}
              className={cn(
                "min-h-9 rounded-lg text-xs font-semibold",
                splitMethod === m.value ? "bg-primary text-primary-foreground" : "text-foreground",
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <SplitInputs
        household={household}
        splitMethod={splitMethod}
        participants={participants}
        setParticipants={setParticipants}
      />
      {preview && (
        <p className="text-sm text-muted">
          Calculated shares — {SPLIT_LABELS[splitMethod]}:{" "}
          {preview.map((s) => `${memberName(s.memberId)} ${formatPaiseAsInr(s.sharePaise)}`).join(" · ")}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy}
          className="min-h-11 flex-1 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50"
        >
          {busy ? "Saving…" : template ? "Save changes" : "Create recurring bill →"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-11 rounded-lg border border-border px-5 text-sm font-semibold"
        >
          Cancel
        </button>
      </div>
      {!template && (
        <p className="text-xs text-muted">Draft will be generated for the current month.</p>
      )}
    </form>
  );
}

export function BillsClient({
  household,
  instances,
  templates,
  monthLabel,
}: {
  household: HouseholdData;
  instances: RecurringInstanceRow[];
  templates: RecurringTemplateRow[];
  monthLabel: string;
}) {
  const router = useRouter();
  const [showCreate, setShowCreate] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<RecurringTemplateRow | null>(null);
  const [confirming, setConfirming] = useState<RecurringInstanceRow | null>(null);
  const [editingInstance, setEditingInstance] = useState<RecurringInstanceRow | null>(null);
  const [confirmAmount, setConfirmAmount] = useState("");
  const [confirmPayer, setConfirmPayer] = useState(household.myMemberId);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const memberName = (id: string) =>
    household.members.find((m) => m.id === id)?.displayName ?? "Member";
  const monthTotal = instances.reduce((s, i) => s + i.amountPaise, 0);
  const confirmedCount = instances.filter((i) => i.status === "confirmed").length;
  const draftCount = instances.filter((i) => i.status === "draft").length;
  const movedOut = household.members.filter((m) => m.status === "inactive");

  async function run(id: string, fn: () => Promise<{ ok: boolean; error?: string }>) {
    setBusyId(id);
    setError(null);
    const res = await fn();
    setBusyId(null);
    if (!res.ok) setError(res.error ?? "Something went wrong.");
    else router.refresh();
  }

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
          {error}
        </p>
      )}

      {/* This month */}
      <section className="rounded-card border border-border bg-surface p-5">
        <h2 className="font-bold">This month — {monthLabel}</h2>
        <p className="text-sm text-muted">
          Monthly plan {formatPaiseAsInr(monthTotal)} · {templates.filter((t) => t.active).length} active bills ·{" "}
          {confirmedCount} confirmed · {draftCount} drafts
        </p>
        {movedOut.length > 0 && (
          <p className="mt-3 rounded-xl bg-warning-bg px-4 py-3 text-sm text-warning">
            Review participants needed — {movedOut.map((m) => m.displayName).join(", ")} moved out. Review
            participants before confirming recurring bills.
          </p>
        )}
        {instances.length === 0 ? (
          <p className="mt-3 text-sm text-muted">
            No recurring bills yet. Add rent, electricity, internet…
          </p>
        ) : (
          <ul className="mt-4 space-y-4">
            {instances.map((inst) => (
              <li key={inst.id} className="rounded-card border border-border p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">{inst.templateName}</p>
                    <p className="text-xs text-muted">
                      Due {new Date(`${inst.dueDate}T12:00:00`).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                        timeZone: "Asia/Kolkata",
                      })}{" "}
                      · {SPLIT_LABELS[inst.splitMethod]} · {inst.memberIds.length} people (
                      {inst.memberIds.map(memberName).join(", ")})
                    </p>
                    {inst.status === "confirmed" && inst.createdExpenseId && (
                      <a href={`/expenses/${inst.createdExpenseId}`} className="text-xs font-semibold text-primary">
                        View expense →
                      </a>
                    )}
                    {inst.status === "skipped" && (
                      <p className="text-xs text-muted">Skipped for this month · Will resume next month</p>
                    )}
                  </div>
                  <div className="text-right">
                    <p className="font-bold tabular-nums">{formatPaiseAsInr(inst.amountPaise)}</p>
                    <span
                      className={cn(
                        "mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-medium",
                        inst.status === "draft" && "bg-warning-bg text-warning",
                        inst.status === "confirmed" && "bg-surface-muted text-owed",
                        inst.status === "skipped" && "bg-surface-muted text-muted",
                      )}
                    >
                      {inst.status === "draft" ? "Draft" : inst.status === "confirmed" ? "Confirmed" : "Skipped"}
                    </span>
                  </div>
                </div>

                {inst.status === "draft" && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyId === inst.id}
                      onClick={() => {
                        setConfirming(inst);
                        setConfirmAmount((inst.amountPaise / 100).toFixed(2));
                        setConfirmPayer(household.myMemberId);
                        setEditingInstance(null);
                      }}
                      className="min-h-9 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground disabled:opacity-50"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingInstance(inst);
                        setConfirming(null);
                      }}
                      className="min-h-9 rounded-lg border border-border px-4 text-xs font-semibold"
                    >
                      Edit before confirming
                    </button>
                    <button
                      type="button"
                      disabled={busyId === inst.id}
                      onClick={() =>
                        run(inst.id, () => skipInstanceAction(inst.id))
                      }
                      className="min-h-9 rounded-lg border border-border px-4 text-xs font-semibold disabled:opacity-50"
                    >
                      Skip this month
                    </button>
                  </div>
                )}
                {inst.status === "skipped" && (
                  <button
                    type="button"
                    disabled={busyId === inst.id}
                    onClick={() => run(inst.id, () => restoreInstanceAction(inst.id))}
                    className="mt-3 min-h-9 rounded-lg border border-border px-4 text-xs font-semibold disabled:opacity-50"
                  >
                    Restore to draft
                  </button>
                )}

                {confirming?.id === inst.id && (
                  <form
                    className="mt-3 space-y-2 rounded-xl bg-surface-muted p-3"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      let amount: number | undefined;
                      try {
                        amount = parseInrToPaise(confirmAmount);
                      } catch {
                        setError("Enter a valid amount.");
                        return;
                      }
                      await run(inst.id, () =>
                        confirmInstanceAction(inst.id, confirmPayer, amount),
                      );
                      setConfirming(null);
                    }}
                  >
                    <p className="text-sm font-semibold">Confirm {inst.templateName}</p>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-xs">
                        Amount
                        <input
                          inputMode="decimal"
                          value={confirmAmount}
                          onChange={(e) => setConfirmAmount(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm tabular-nums outline-none focus:border-primary"
                        />
                      </label>
                      <label className="text-xs">
                        Paid by
                        <select
                          value={confirmPayer}
                          onChange={(e) => setConfirmPayer(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-border bg-surface px-2 py-2 text-sm outline-none focus:border-primary"
                        >
                          {household.members
                            .filter((m) => m.status === "active")
                            .map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.displayName}
                                {m.id === household.myMemberId ? " (you)" : ""}
                              </option>
                            ))}
                        </select>
                      </label>
                    </div>
                    <p className="text-xs text-muted">
                      Creates one expense, split {SPLIT_LABELS[inst.splitMethod].toLowerCase()} among{" "}
                      {inst.memberIds.map(memberName).join(", ")}. Confirming twice is safe — the second
                      confirm reports “Already confirmed” and creates nothing.
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        disabled={busyId === inst.id}
                        className="min-h-9 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground disabled:opacity-50"
                      >
                        Confirm &amp; create expense
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirming(null)}
                        className="min-h-9 rounded-lg border border-border px-4 text-xs font-semibold"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {editingInstance?.id === inst.id && (
                  <InstanceEditForm
                    household={household}
                    instance={inst}
                    onDone={() => {
                      setEditingInstance(null);
                      router.refresh();
                    }}
                    onCancel={() => setEditingInstance(null)}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Templates */}
      <section className="rounded-card border border-border bg-surface p-5">
        <div className="flex items-center justify-between">
          <h2 className="font-bold">Templates — {templates.length} recurring rules</h2>
          <button
            type="button"
            onClick={() => {
              setShowCreate((v) => !v);
              setEditingTemplate(null);
            }}
            className="min-h-9 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground"
          >
            Add recurring bill
          </button>
        </div>
        <p className="mt-1 text-xs text-muted">Auto-generates monthly drafts.</p>
        {showCreate && !editingTemplate && (
          <div className="mt-4">
            <TemplateForm
              household={household}
              template={null}
              onDone={() => {
                setShowCreate(false);
                router.refresh();
              }}
              onCancel={() => setShowCreate(false)}
            />
          </div>
        )}
        {editingTemplate && (
          <div className="mt-4">
            <TemplateForm
              household={household}
              template={editingTemplate}
              onDone={() => {
                setEditingTemplate(null);
                router.refresh();
              }}
              onCancel={() => setEditingTemplate(null)}
            />
          </div>
        )}
        <ul className="mt-4 space-y-3">
          {templates.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2 rounded-card border border-border p-4 text-sm">
              <div>
                <p className="font-semibold">{t.name}</p>
                <p className="text-xs text-muted">
                  Due {t.dueDay}th · {SPLIT_LABELS[t.splitMethod]} · {t.memberIds.length} people ·{" "}
                  {t.categoryName}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="font-bold tabular-nums">{formatPaiseAsInr(t.amountPaise)}</span>
                <button
                  type="button"
                  onClick={() => {
                    setEditingTemplate(t);
                    setShowCreate(false);
                  }}
                  className="min-h-9 rounded-lg border border-border px-3 text-xs font-semibold"
                >
                  Edit
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={t.active}
                  aria-label={`${t.active ? "Deactivate" : "Activate"} ${t.name}`}
                  disabled={busyId === t.id}
                  onClick={() => run(t.id, () => toggleTemplateAction(t.id, !t.active))}
                  className={cn(
                    "flex h-7 w-12 items-center rounded-full px-1 transition-colors disabled:opacity-50",
                    t.active ? "justify-end bg-primary" : "justify-start bg-surface-muted",
                  )}
                >
                  <span className="size-5 rounded-full bg-white shadow" />
                </button>
              </div>
            </li>
          ))}
          {templates.length === 0 && !showCreate && (
            <li className="text-sm text-muted">
              No recurring bills yet. Add rent, electricity, internet, domestic help, or subscriptions to
              auto-generate every month.
            </li>
          )}
        </ul>
      </section>
    </div>
  );
}

function InstanceEditForm({
  household,
  instance,
  onDone,
  onCancel,
}: {
  household: HouseholdData;
  instance: RecurringInstanceRow;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [amount, setAmount] = useState((instance.amountPaise / 100).toFixed(2));
  const [participants, setParticipants] = useState<ParticipantState[]>(() =>
    initialParticipants(
      household,
      instance.memberIds,
      instance.participantInputs,
      instance.splitMethod,
    ),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const formData = new FormData();
    formData.set("amount", amount);
    formData.set("splitMethod", instance.splitMethod);
    formData.set(
      "participants",
      JSON.stringify(buildParticipantsJson(participants, instance.splitMethod)),
    );
    const res = await updateInstanceAction(instance.id, null, formData);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onDone();
  }

  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-xl bg-surface-muted p-3">
      <p className="text-sm font-semibold">Edit this month&rsquo;s draft — template unchanged</p>
      {error && (
        <p role="alert" className="rounded-lg bg-warning-bg px-3 py-2 text-sm font-medium text-warning">
          {error}
        </p>
      )}
      <label className="block text-xs">
        Amount
        <input
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm tabular-nums outline-none focus:border-primary"
        />
      </label>
      <SplitInputs
        household={household}
        splitMethod={instance.splitMethod}
        participants={participants}
        setParticipants={setParticipants}
      />
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy}
          className="min-h-9 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save draft"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-9 rounded-lg border border-border px-4 text-xs font-semibold"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
