"use client";

/* eslint-disable react-hooks/set-state-in-effect -- The sheet is a fresh
 * form each time it opens: its state is intentionally re-initialised
 * from props in an effect keyed on [open, initialExpense, duplicate]. */

/**
 * Add / Edit Expense bottom sheet (PRD §5.4; Stitch "Add Expense").
 *
 * Mobile: bottom sheet (20px top radius, grab handle, dimmed scrim).
 * Desktop: centred dialog. Amount keypad, description, merchant,
 * category chips, date (default today IST, max today), paid by,
 * participants (default all active), split method (Equal / Selected /
 * Custom / Percent) with a LIVE share preview from the Phase 2
 * allocateShares — preview only; the server recomputes shares and
 * the SQL function recomputes them again before commit.
 *
 * Custom amounts must sum exactly; percentages must total 100%.
 * The Save button stays disabled until they do (Stitch amber warning).
 * Saved groups: pick one, or save the current selection. A group
 * containing an inactive member shows a warning and excludes them.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ScanLine, X } from "lucide-react";
import { allocateShares } from "@/domains/splits";
import { todayIST } from "@/lib/dates";
import { formatPaiseAsInr, parseInrToPaise } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/shared/avatar";
import { saveGroupAction } from "@/server/actions/households";
import { attachScanToExpenseAction, startReceiptScanAction } from "@/server/actions/ocr";
import {
  createExpenseAction,
  updateExpenseAction,
  type ExpenseActionResult,
} from "@/server/actions/expenses";
import type { ExpenseRow, HouseholdData } from "@/server/data";
import type { ParticipantInput, SplitMethod } from "@/types";

type MethodTab = "equal" | "custom" | "percent";

function percentToBasisPoints(value: string): number | null {
  const cleaned = value.trim();
  if (!/^\d{0,3}(\.\d{1,2})?$/.test(cleaned) || cleaned === "" || cleaned === ".") return null;
  const [whole, frac = ""] = cleaned.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

function rupeesToPaiseOrNull(value: string): number | null {
  try {
    return parseInrToPaise(value.trim() === "" ? "0" : value);
  } catch {
    return null;
  }
}

export function AddExpenseSheet({
  open,
  onClose,
  household,
  initialExpense,
  duplicate = false,
}: {
  open: boolean;
  onClose: () => void;
  household: HouseholdData;
  /** Null = create. Set = edit (unless `duplicate`, which creates a copy). */
  initialExpense: ExpenseRow | null;
  duplicate?: boolean;
}) {
  const router = useRouter();
  const editing = initialExpense && !duplicate ? initialExpense : null;
  const activeMembers = useMemo(
    () => household.members.filter((m) => m.status === "active"),
    [household.members],
  );

  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [merchant, setMerchant] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [expenseDate, setExpenseDate] = useState(todayIST());
  const [paidBy, setPaidBy] = useState(household.myMemberId);
  const [method, setMethod] = useState<MethodTab>("equal");
  const [selectedIds, setSelectedIds] = useState<string[]>(
    activeMembers.map((m) => m.id),
  );
  const [groupId, setGroupId] = useState<string | null>(null);
  const [customValues, setCustomValues] = useState<Record<string, string>>({});
  const [percentValues, setPercentValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState<{
    currentVersion: number;
    updatedBy: string;
    updatedAt: string;
  } | null>(null);
  const [version, setVersion] = useState(1);
  const [saveGroupName, setSaveGroupName] = useState("");
  const [saveGroupMessage, setSaveGroupMessage] = useState<string | null>(null);
  // Receipt scan (Phase 9): suggestions only, never auto-saved.
  const [scanStatus, setScanStatus] = useState<"idle" | "scanning" | "done" | "failed">("idle");
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [scanWarnings, setScanWarnings] = useState<string[]>([]);
  const [scanJobId, setScanJobId] = useState<string | null>(null);
  const scanInputRef = useRef<HTMLInputElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  // (Re)initialise whenever the sheet opens or the edited expense changes.
  useEffect(() => {
    if (!open) return;
    const src = initialExpense;
    setAmount(src ? (src.amountPaise / 100).toFixed(2) : "");
    setDescription(src ? src.description : "");
    setMerchant(src ? (src.merchantName ?? "") : "");
    setCategoryId(src ? src.categoryId : (household.categories[0]?.id ?? ""));
    setExpenseDate(src ? src.expenseDate : todayIST());
    setPaidBy(src ? src.paidByMemberId : household.myMemberId);
    setMethod(
      src?.splitMethod === "custom_amounts"
        ? "custom"
        : src?.splitMethod === "percentages"
          ? "percent"
          : "equal",
    );
    setSelectedIds(
      src
        ? src.shares.map((s) => s.memberId)
        : activeMembers.map((m) => m.id),
    );
    setGroupId(src?.participantGroupId ?? null);
    setCustomValues(
      src?.splitMethod === "custom_amounts"
        ? Object.fromEntries(
            src.shares.map((s) => [s.memberId, (s.sharePaise / 100).toFixed(2)]),
          )
        : {},
    );
    setPercentValues(
      src?.splitMethod === "percentages"
        ? Object.fromEntries(
            src.shares.map((s) => [
              s.memberId,
              s.inputBasisPoints == null ? "" : (s.inputBasisPoints / 100).toString(),
            ]),
          )
        : {},
    );
    setFormError(null);
    setFieldErrors({});
    setConflict(null);
    setVersion(src && !duplicate ? src.version : 1);
    setSaveGroupName("");
    setSaveGroupMessage(null);
    setScanStatus("idle");
    setScanMessage(null);
    setScanWarnings([]);
    setScanJobId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialExpense, duplicate]);

  // Close on Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const selectedGroup = household.groups.find((g) => g.id === groupId) ?? null;
  const groupHasInactive =
    selectedGroup?.memberIds.some(
      (id) => household.members.find((m) => m.id === id)?.status === "inactive",
    ) ?? false;

  const amountPaise = useMemo(() => {
    if (amount.trim() === "") return null;
    try {
      return parseInrToPaise(amount);
    } catch {
      return null;
    }
  }, [amount]);

  const splitMethod: SplitMethod = useMemo(() => {
    if (method === "custom") return "custom_amounts";
    if (method === "percent") return "percentages";
    return selectedIds.length === activeMembers.length ? "equal_all" : "equal_selected";
  }, [method, selectedIds.length, activeMembers.length]);

  const participants: ParticipantInput[] = useMemo(() => {
    return selectedIds.map((memberId, i) => {
      const base: ParticipantInput = { memberId, allocationOrder: i };
      if (method === "custom") {
        const paise = rupeesToPaiseOrNull(customValues[memberId] ?? "");
        return { ...base, inputValue: paise ?? 0 };
      }
      if (method === "percent") {
        const bp = percentToBasisPoints(percentValues[memberId] ?? "");
        return { ...base, inputValue: bp ?? 0 };
      }
      return base;
    });
  }, [selectedIds, method, customValues, percentValues]);

  const preview = useMemo(() => {
    if (amountPaise == null || participants.length === 0) return null;
    try {
      return allocateShares(amountPaise, splitMethod, participants);
    } catch (e) {
      return { error: e instanceof Error ? e.message : "Invalid split." };
    }
  }, [amountPaise, participants, splitMethod]);

  const previewError =
    preview && "error" in preview ? preview.error : null;
  const previewShares =
    preview && !("error" in preview) ? preview : null;

  const customTotal = useMemo(() => {
    if (method !== "custom") return null;
    let total = 0;
    for (const id of selectedIds) {
      const v = rupeesToPaiseOrNull(customValues[id] ?? "");
      if (v == null) return null;
      total += v;
    }
    return total;
  }, [method, selectedIds, customValues]);

  const percentTotal = useMemo(() => {
    if (method !== "percent") return null;
    let total = 0;
    for (const id of selectedIds) {
      const v = percentToBasisPoints(percentValues[id] ?? "");
      if (v == null) return null;
      total += v;
    }
    return total;
  }, [method, selectedIds, percentValues]);

  const customMismatch =
    method === "custom" &&
    amountPaise != null &&
    customTotal != null &&
    customTotal !== amountPaise;
  const percentMismatch =
    method === "percent" && percentTotal != null && percentTotal !== 10_000;

  const canSave =
    amountPaise != null &&
    description.trim().length > 0 &&
    categoryId !== "" &&
    selectedIds.length > 0 &&
    !customMismatch &&
    !percentMismatch &&
    previewShares != null &&
    !submitting;

  function keypadPress(key: string) {
    setAmount((prev) => {
      if (key === "⌫") return prev.slice(0, -1);
      if (key === ".") {
        if (prev.includes(".")) return prev;
        return prev === "" ? "0." : `${prev}.`;
      }
      const next = prev + key;
      const [, frac] = next.split(".");
      if (frac && frac.length > 2) return prev;
      if (next.replace(".", "").length > 9) return prev;
      return next;
    });
  }

  function applyGroup(id: string | null) {
    setGroupId(id);
    if (id === null) {
      setSelectedIds(activeMembers.map((m) => m.id));
      return;
    }
    const group = household.groups.find((g) => g.id === id);
    if (!group) return;
    // Inactive members are excluded from new expenses (PRD E14) —
    // never silently re-added, and the warning banner says so.
    setSelectedIds(
      group.memberIds.filter(
        (memberId) =>
          household.members.find((m) => m.id === memberId)?.status === "active",
      ),
    );
  }

  function toggleMember(memberId: string) {
    setGroupId(null);
    setSelectedIds((prev) =>
      prev.includes(memberId)
        ? prev.filter((id) => id !== memberId)
        : [...prev, memberId],
    );
  }

  /**
   * Receipt scan (Phase 9): uploads the receipt, runs local OCR, and
   * prefills the editable form fields from the suggestions. Fields the
   * OCR could not read confidently stay as they were — nothing is
   * saved here; the expense is created only by Save expense.
   */
  async function handleScanFile(file: File) {
    setScanStatus("scanning");
    setScanMessage(null);
    setScanWarnings([]);
    const formData = new FormData();
    formData.set("file", file);
    const res = await startReceiptScanAction(formData);
    if (!res.ok) {
      setScanStatus("failed");
      setScanMessage(res.error);
      return;
    }
    const s = res.suggestions;
    if (s.amountPaise) setAmount((s.amountPaise.value / 100).toFixed(2));
    if (s.merchant) setMerchant(s.merchant.value);
    if (s.description && description.trim() === "") setDescription(s.description.value);
    if (s.expenseDate) setExpenseDate(s.expenseDate.value);
    if (
      s.categoryId &&
      household.categories.some((c) => c.id === s.categoryId?.value)
    ) {
      setCategoryId(s.categoryId.value);
    }
    setScanJobId(res.jobId);
    setScanWarnings(s.warnings);
    setScanStatus("done");
    setScanMessage(
      s.merchant || s.amountPaise || s.expenseDate
        ? "Suggestions filled in — check them before saving."
        : "Couldn't read much from this receipt — enter the details manually.",
    );
  }

  async function handleSave(overwriteVersion?: number) {
    if (!canSave && overwriteVersion === undefined) return;
    setSubmitting(true);
    setFormError(null);
    setFieldErrors({});
    const formData = new FormData();
    formData.set("amount", amount);
    formData.set("description", description);
    formData.set("merchant", merchant);
    formData.set("categoryId", categoryId);
    formData.set("expenseDate", expenseDate);
    formData.set("paidByMemberId", paidBy);
    formData.set("splitMethod", splitMethod);
    formData.set("participants", JSON.stringify(participants));
    if (groupId) formData.set("participantGroupId", groupId);

    let result: ExpenseActionResult;
    if (editing) {
      result = await updateExpenseAction(
        editing.id,
        overwriteVersion ?? version,
        null,
        formData,
      );
    } else {
      result = await createExpenseAction(null, formData);
    }
    setSubmitting(false);
    if (result.ok) {
      // Attach the scanned receipt to the new expense. A failed
      // attach never blocks the save — the receipt can be re-added
      // from the expense detail page.
      if (!editing && scanJobId && result.expenseId) {
        await attachScanToExpenseAction(result.expenseId, scanJobId);
      }
      router.refresh();
      onClose();
      return;
    }
    setFormError(result.error);
    if (result.fieldErrors) setFieldErrors(result.fieldErrors);
    if (result.conflict) {
      setConflict(result.conflict);
      setVersion(result.conflict.currentVersion);
    }
  }

  async function handleSaveGroup() {
    if (!saveGroupName.trim()) return;
    const formData = new FormData();
    formData.set("name", saveGroupName);
    for (const id of selectedIds) formData.append("memberIds", id);
    const result = await saveGroupAction(null, formData);
    if (result.ok) {
      setSaveGroupMessage(`Saved “${saveGroupName.trim()}” for next time.`);
      setSaveGroupName("");
      router.refresh();
    } else {
      setSaveGroupMessage(result.error);
    }
  }

  if (!open) return null;

  const shareFor = (id: string) =>
    previewShares?.find((s) => s.memberId === id)?.sharePaise;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={editing ? "Edit expense" : "Add expense"}
    >
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 bg-black/50"
      />
      <div
        ref={sheetRef}
        className="relative max-h-[92dvh] w-full max-w-[480px] overflow-y-auto rounded-t-[20px] bg-surface shadow-xl md:rounded-[20px]"
      >
        <div className="mx-auto mt-2 h-1 w-9 rounded-full bg-border md:hidden" />
        <div className="flex items-center justify-between px-5 pt-3 pb-1">
          <h2 className="text-lg font-bold">
            {editing ? "Edit expense" : "Add expense"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex size-11 items-center justify-center rounded-full hover:bg-surface-muted"
          >
            <X className="size-5" />
          </button>
        </div>

        <div className="space-y-5 px-5 pb-6">
          {conflict && (
            <div className="rounded-xl border border-warning bg-warning-bg p-4">
              <p className="font-semibold text-warning">
                Changed by another member
              </p>
              <p className="mt-1 text-sm">
                This expense was changed by {conflict.updatedBy}
                {conflict.updatedAt
                  ? ` on ${new Date(conflict.updatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}`
                  : ""}
                . Your changes were not saved.
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    router.refresh();
                    onClose();
                  }}
                  className="min-h-11 rounded-lg border border-border bg-surface px-4 text-sm font-semibold"
                >
                  Reload
                </button>
                <button
                  type="button"
                  onClick={() => handleSave(conflict.currentVersion)}
                  className="min-h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground"
                >
                  Overwrite anyway
                </button>
              </div>
            </div>
          )}

          {formError && !conflict && (
            <p role="alert" className="rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
              {formError}
            </p>
          )}

          {/* Scan receipt (Phase 9) — suggestions only, create only. */}
          {!editing && (
            <div className="rounded-xl border border-border bg-surface-muted p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold">Scan a receipt</p>
                <button
                  type="button"
                  disabled={scanStatus === "scanning"}
                  onClick={() => scanInputRef.current?.click()}
                  className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-surface px-4 text-sm font-semibold disabled:opacity-50"
                >
                  <ScanLine className="size-4" aria-hidden="true" />
                  {scanStatus === "scanning" ? "Scanning…" : "Scan receipt"}
                </button>
              </div>
              <input
                ref={scanInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                capture="environment"
                data-testid="scan-receipt-input"
                className="hidden"
                aria-label="Receipt image to scan"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void handleScanFile(file);
                }}
              />
              <p className="mt-2 text-xs text-muted">
                Receipts are scanned on this server — images are not sent to any third party.
                Suggestions fill the form below; check them before saving.
              </p>
              {scanStatus === "scanning" && (
                <p role="status" className="mt-2 text-sm font-medium">
                  Scanning…
                </p>
              )}
              {scanStatus === "done" && scanMessage && (
                <p role="status" className="mt-2 text-sm font-medium text-owed">
                  {scanMessage}
                </p>
              )}
              {scanStatus === "failed" && scanMessage && (
                <p role="alert" className="mt-2 text-sm font-medium text-warning">
                  {scanMessage}
                </p>
              )}
              {scanWarnings.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {scanWarnings.map((w) => (
                    <li key={w} className="text-xs text-muted">
                      • {w}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Amount + keypad */}
          <div>
            <label htmlFor="expense-amount" className="text-xs font-semibold tracking-wide text-muted uppercase">
              Total amount
            </label>
            <div className="mt-1 flex items-baseline gap-1 border-b-2 border-primary pb-1">
              <span className="text-2xl font-bold">₹</span>
              <input
                id="expense-amount"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
                className="w-full bg-transparent text-4xl font-bold tabular-nums outline-none placeholder:text-muted/50"
              />
            </div>
            {fieldErrors.amount && <p className="mt-1 text-sm text-owe">{fieldErrors.amount}</p>}
            <div className="mt-3 grid grid-cols-3 gap-2">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "⌫"].map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => keypadPress(key)}
                  className="flex min-h-11 items-center justify-center rounded-lg bg-surface-muted text-lg font-semibold hover:bg-border"
                >
                  {key}
                </button>
              ))}
            </div>
          </div>

          {/* Description / merchant */}
          <div className="space-y-3">
            <div>
              <label htmlFor="expense-description" className="text-xs font-semibold tracking-wide text-muted uppercase">
                What&rsquo;s this for?
              </label>
              <input
                id="expense-description"
                value={description}
                maxLength={120}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Groceries"
                className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
              />
              {fieldErrors.description && <p className="mt-1 text-sm text-owe">{fieldErrors.description}</p>}
            </div>
            <div>
              <label htmlFor="expense-merchant" className="text-xs font-semibold tracking-wide text-muted uppercase">
                Merchant <span className="font-normal normal-case">(optional)</span>
              </label>
              <input
                id="expense-merchant"
                value={merchant}
                maxLength={120}
                onChange={(e) => setMerchant(e.target.value)}
                placeholder="Nature's Basket"
                className="mt-1 w-full rounded-lg border border-border bg-surface px-4 py-3 text-base outline-none focus:border-primary"
              />
            </div>
          </div>

          {/* Categories */}
          <div>
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Category</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {household.categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategoryId(c.id)}
                  aria-pressed={categoryId === c.id}
                  className={cn(
                    "min-h-11 rounded-full dark:rounded-lg border px-4 text-sm font-semibold",
                    categoryId === c.id
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-surface",
                  )}
                >
                  {c.name}
                </button>
              ))}
            </div>
            {fieldErrors.categoryId && <p className="mt-1 text-sm text-owe">{fieldErrors.categoryId}</p>}
          </div>

          {/* Paid by / date */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="expense-paidby" className="text-xs font-semibold tracking-wide text-muted uppercase">
                Paid by
              </label>
              <select
                id="expense-paidby"
                value={paidBy}
                onChange={(e) => setPaidBy(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm font-semibold outline-none"
              >
                {activeMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                    {m.id === household.myMemberId ? " (you)" : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="expense-date" className="text-xs font-semibold tracking-wide text-muted uppercase">
                Date
              </label>
              <input
                id="expense-date"
                type="date"
                value={expenseDate}
                max={todayIST()}
                onChange={(e) => setExpenseDate(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm font-semibold outline-none"
              />
            </div>
          </div>

          {/* Participants */}
          <div>
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold tracking-wide text-muted uppercase">
                Split with
              </p>
              {household.groups.length > 0 && (
                <select
                  aria-label="Saved group"
                  value={groupId ?? ""}
                  onChange={(e) => applyGroup(e.target.value === "" ? null : e.target.value)}
                  className="min-h-9 rounded-lg border border-border bg-surface px-3 text-sm font-semibold outline-none"
                >
                  <option value="">Everyone</option>
                  {household.groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {groupHasInactive && (
              <p className="mt-2 rounded-xl bg-warning-bg px-3 py-2 text-sm text-warning">
                This group includes a member who moved out. They are
                excluded from this expense — review the split before saving.
              </p>
            )}
            <ul className="mt-2 space-y-1">
              {activeMembers.map((m, i) => {
                const selected = selectedIds.includes(m.id);
                const share = shareFor(m.id);
                return (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => toggleMember(m.id)}
                      aria-pressed={selected}
                      className={cn(
                        "flex min-h-11 w-full items-center gap-3 rounded-xl px-2 py-2 text-left",
                        selected ? "bg-primary-soft/60" : "opacity-60",
                      )}
                    >
                      <span
                        className={cn(
                          "flex size-6 items-center justify-center rounded-full border-2 text-xs font-bold",
                          selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface",
                        )}
                        aria-hidden
                      >
                        {selected ? "✓" : ""}
                      </span>
                      <Avatar name={m.displayName} tone={i} size="sm" />
                      <span className="flex-1 text-sm font-semibold">
                        {m.displayName}
                        {m.id === household.myMemberId ? " (you)" : ""}
                      </span>
                      {share != null && (
                        <span className="text-sm font-semibold tabular-nums">
                          {formatPaiseAsInr(share)}
                        </span>
                      )}
                    </button>
                    {selected && method === "custom" && (
                      <div className="ml-11 flex items-center gap-2 pb-2">
                        <span className="text-sm text-muted">₹</span>
                        <input
                          aria-label={`Custom share for ${m.displayName}`}
                          inputMode="decimal"
                          value={customValues[m.id] ?? ""}
                          onChange={(e) =>
                            setCustomValues((v) => ({
                              ...v,
                              [m.id]: e.target.value.replace(/[^\d.]/g, ""),
                            }))
                          }
                          placeholder="0.00"
                          className="w-32 rounded-lg border border-border bg-surface px-3 py-2 text-sm tabular-nums outline-none focus:border-primary"
                        />
                      </div>
                    )}
                    {selected && method === "percent" && (
                      <div className="ml-11 flex items-center gap-2 pb-2">
                        <input
                          aria-label={`Percentage share for ${m.displayName}`}
                          inputMode="decimal"
                          value={percentValues[m.id] ?? ""}
                          onChange={(e) =>
                            setPercentValues((v) => ({
                              ...v,
                              [m.id]: e.target.value.replace(/[^\d.]/g, ""),
                            }))
                          }
                          placeholder="0"
                          className="w-24 rounded-lg border border-border bg-surface px-3 py-2 text-sm tabular-nums outline-none focus:border-primary"
                        />
                        <span className="text-sm text-muted">%</span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {fieldErrors.participants && (
              <p className="mt-1 text-sm text-owe">{fieldErrors.participants}</p>
            )}
          </div>

          {/* Split method */}
          <div>
            <p className="text-xs font-semibold tracking-wide text-muted uppercase">Split method</p>
            <div className="mt-2 grid grid-cols-3 rounded-xl bg-surface-muted p-1">
              {(
                [
                  ["equal", "Equal"],
                  ["custom", "Custom"],
                  ["percent", "Percent"],
                ] as Array<[MethodTab, string]>
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setMethod(value)}
                  aria-pressed={method === value}
                  className={cn(
                    "min-h-11 rounded-lg text-sm font-semibold",
                    method === value ? "bg-primary text-primary-foreground" : "text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Live preview / warnings */}
          <div>
            {previewError && (
              <p className="rounded-xl bg-warning-bg px-4 py-3 text-sm text-warning">{previewError}</p>
            )}
            {previewShares && amountPaise != null && (
              <p className="rounded-xl bg-surface-muted px-4 py-3 text-sm">
                <span className="font-semibold text-owed">
                  {formatPaiseAsInr(amountPaise)} · fully assigned
                </span>{" "}
                · {previewShares.length} share{previewShares.length === 1 ? "" : "s"}
                {splitMethod === "equal_all" ? " · equal among everyone" : ""}
              </p>
            )}
            {customMismatch && customTotal != null && amountPaise != null && (
              <p className="mt-2 rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
                ⚠️ {formatPaiseAsInr(amountPaise - customTotal)} left to assign (
                {formatPaiseAsInr(customTotal)} of {formatPaiseAsInr(amountPaise)} assigned).
                Amounts must equal the total to save.
              </p>
            )}
            {percentMismatch && percentTotal != null && (
              <p className="mt-2 rounded-xl bg-warning-bg px-4 py-3 text-sm font-medium text-warning">
                ⚠️ Percentages total {(percentTotal / 100).toFixed(2)}% — they must total 100%.
              </p>
            )}
          </div>

          {/* Save current selection as a group */}
          {selectedIds.length > 0 && selectedIds.length < activeMembers.length && (
            <div className="flex items-center gap-2">
              <input
                aria-label="Group name"
                value={saveGroupName}
                maxLength={50}
                onChange={(e) => setSaveGroupName(e.target.value)}
                placeholder="Save this selection as a group…"
                className="min-h-11 flex-1 rounded-lg border border-border bg-surface px-3 text-sm outline-none focus:border-primary"
              />
              <button
                type="button"
                onClick={handleSaveGroup}
                disabled={!saveGroupName.trim()}
                className="min-h-11 rounded-lg border border-border px-4 text-sm font-semibold disabled:opacity-50"
              >
                Save group
              </button>
            </div>
          )}
          {saveGroupMessage && <p className="text-sm text-muted">{saveGroupMessage}</p>}

          <button
            type="button"
            onClick={() => handleSave()}
            disabled={!canSave}
            className="min-h-12 w-full rounded-lg bg-primary py-3 text-base font-semibold text-primary-foreground disabled:opacity-50"
          >
            {submitting ? "Saving…" : editing ? "Save changes" : "Save expense"}
          </button>
          <p className="text-center text-xs text-muted">
            Shares are a preview — the server recomputes them before saving.
          </p>
        </div>
      </div>
    </div>
  );
}
