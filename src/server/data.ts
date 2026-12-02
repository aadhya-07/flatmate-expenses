/**
 * Unified data access for Phases 4–5.
 *
 * One typed surface, two backends:
 * - Supabase mode: RLS-protected reads + `supabase.rpc()` for the
 *   transactional SQL functions (the financial integrity boundary).
 * - Local-dev mode: direct Postgres reads + `select public.fn(...)`
 *   with the auth-shim GUC, so the same SQL functions run in E2E.
 *
 * Reads never trust a browser-supplied household id: callers pass the
 * household id that `getActiveHousehold` resolved from the session.
 * Financial writes NEVER go through direct client/table writes — they
 * always go through the Phase 3 SQL functions via `callRpc`.
 */
import { createClient as createSupabaseServerClient } from "@/lib/supabase/server";
import { localQuery, localQueryAsUser } from "@/server/db/local";
import { getBackendMode } from "@/server/mode";
import type { SplitMethod } from "@/types";

export interface HouseholdMemberRow {
  id: string;
  userId: string;
  displayName: string;
  /** UPI ID for the "Pay with UPI" link (PRD §5.6); null when unset. */
  upiId: string | null;
  status: "active" | "inactive";
  joinedAt: string;
  leftAt: string | null;
}

export interface CategoryRow {
  id: string;
  name: string;
  icon: string | null;
  color: string | null;
  sortOrder: number;
}

export interface ParticipantGroupRow {
  id: string;
  name: string;
  memberIds: string[];
}

export interface HouseholdData {
  householdId: string;
  name: string;
  myMemberId: string;
  members: HouseholdMemberRow[];
  categories: CategoryRow[];
  groups: ParticipantGroupRow[];
}

export interface ExpenseShareRow {
  memberId: string;
  sharePaise: number;
  allocationOrder: number;
  inputBasisPoints: number | null;
}

export interface ExpenseRow {
  id: string;
  householdId: string;
  description: string;
  merchantName: string | null;
  amountPaise: number;
  expenseDate: string;
  paidByMemberId: string;
  categoryId: string;
  categoryName: string;
  splitMethod: SplitMethod;
  participantGroupId: string | null;
  version: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
  shares: ExpenseShareRow[];
}

export interface AuditRow {
  id: number;
  actorUserId: string;
  actorName: string;
  entityType: string;
  entityId: string;
  action: string;
  beforeData: unknown;
  afterData: unknown;
  createdAt: string;
}

export interface BalanceRow {
  memberId: string;
  netPositionPaise: number;
}

export interface SuggestionRow {
  fromMemberId: string;
  toMemberId: string;
  amountPaise: number;
}

export interface DraftInstanceRow {
  id: string;
  templateName: string;
  amountPaise: number;
  dueDate: string;
  status: "draft" | "confirmed" | "skipped";
  splitMethod: SplitMethod;
  createdExpenseId: string | null;
}

export interface SettlementRow {
  id: string;
  payerMemberId: string;
  payeeMemberId: string;
  amountPaise: number;
  settlementDate: string;
  note: string | null;
  version: number;
  deletedAt: string | null;
  createdAt: string;
  createdBy: string;
}

export interface RecurringTemplateRow {
  id: string;
  name: string;
  amountPaise: number;
  categoryId: string;
  categoryName: string;
  dueDay: number;
  splitMethod: SplitMethod;
  active: boolean;
  memberIds: string[];
  participantInputs: Array<{ memberId: string; allocationOrder: number; inputValue: number | null }>;
}

export interface RecurringInstanceRow {
  id: string;
  templateId: string;
  templateName: string;
  categoryName: string;
  billingMonth: string;
  dueDate: string;
  status: "draft" | "confirmed" | "skipped";
  amountPaise: number;
  splitMethod: SplitMethod;
  createdExpenseId: string | null;
  memberIds: string[];
  participantInputs: Array<{ memberId: string; allocationOrder: number; inputValue: number | null }>;
}

export interface AttachmentRow {
  id: string;
  expenseId: string;
  storagePath: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  deletedAt: string | null;
}

export interface MonthHistory {
  month: string;
  monthStart: string;
  monthEnd: string;
  totalSpendPaise: number;
  expenseCount: number;
  settlementCount: number;
  paidByMember: Map<string, number>;
  shareByMember: Map<string, number>;
  /** Net positions at month end, from records dated on/before month end. */
  balances: BalanceRow[];
  expenses: ExpenseRow[];
  settlements: SettlementRow[];
}

export interface BudgetRow {
  id: string;
  categoryId: string;
  categoryName: string;
  capPaise: number;
}

export interface ExpenseFilters {
  month?: string; // "YYYY-MM"
  categoryIds?: string[];
  payerMemberId?: string;
  participantMemberId?: string;
  splitMethod?: SplitMethod;
  search?: string;
  includeDeleted?: boolean;
}

function supabaseError(message: unknown): Error {
  return new Error(
    typeof message === "string" ? message : "Database request failed.",
  );
}

/** Ordered parameter names for each transactional SQL function. */
const RPC_PARAMS: Record<string, string[]> = {
  create_household: ["p_name"],
  join_household: ["p_code"],
  regenerate_invite: ["p_household_id"],
  leave_household: ["p_household_id", "p_effective_date"],
  create_expense: [
    "p_household_id",
    "p_description",
    "p_merchant_name",
    "p_amount_paise",
    "p_expense_date",
    "p_paid_by_member_id",
    "p_category_id",
    "p_split_method",
    "p_participants",
    "p_split_input",
    "p_participant_group_id",
  ],
  update_expense: [
    "p_expense_id",
    "p_expected_version",
    "p_description",
    "p_merchant_name",
    "p_amount_paise",
    "p_expense_date",
    "p_paid_by_member_id",
    "p_category_id",
    "p_split_method",
    "p_participants",
    "p_split_input",
    "p_participant_group_id",
  ],
  soft_delete_expense: ["p_expense_id", "p_expected_version"],
  restore_expense: ["p_expense_id"],
  create_settlement: [
    "p_household_id",
    "p_payer_member_id",
    "p_payee_member_id",
    "p_amount_paise",
    "p_settlement_date",
    "p_note",
  ],
  update_settlement: [
    "p_settlement_id",
    "p_expected_version",
    "p_payer_member_id",
    "p_payee_member_id",
    "p_amount_paise",
    "p_settlement_date",
    "p_note",
  ],
  soft_delete_settlement: ["p_settlement_id", "p_expected_version"],
  restore_settlement: ["p_settlement_id"],
  generate_recurring_drafts: ["p_household_id", "p_billing_month"],
  confirm_recurring_instance: [
    "p_instance_id",
    "p_payer_member_id",
    "p_amount_paise",
    "p_expense_date",
  ],
  skip_recurring_instance: ["p_instance_id"],
  restore_recurring_instance: ["p_instance_id"],
  update_recurring_instance: ["p_instance_id", "p_amount_paise", "p_participants"],
  create_expense_attachment: [
    "p_expense_id",
    "p_storage_path",
    "p_original_filename",
    "p_mime_type",
    "p_size_bytes",
  ],
  delete_expense_attachment: ["p_attachment_id"],
  create_receipt_scan_job: [
    "p_storage_path",
    "p_original_filename",
    "p_mime_type",
    "p_size_bytes",
  ],
  complete_receipt_scan_job: [
    "p_job_id",
    "p_status",
    "p_extracted_data",
    "p_error_code",
  ],
  cancel_receipt_scan_job: ["p_job_id"],
  household_version: ["p_household_id"],
};

/**
 * Call a transactional SQL function. In Supabase mode this is
 * `supabase.rpc()` (authenticated, RLS + SECURITY DEFINER function
 * checks apply); in local-dev mode it is a direct `select` scoped to
 * the user via the auth-shim GUC. Returns the raw `data` payload.
 */
export async function callRpc<T>(
  userId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.rpc(name, args);
    if (error) throw supabaseError(error.message);
    return data as T;
  }
  if (mode === "local") {
    if (name === "create_household") {
      // Table-returning function: select * gives one row per output row.
      const rows = await localQueryAsUser<Record<string, unknown>>(
        userId,
        `select * from public.create_household($1)`,
        [args.p_name ?? null],
      );
      return rows as T;
    }
    const paramNames = RPC_PARAMS[name];
    if (!paramNames) throw new Error(`Unknown RPC function: ${name}.`);
    const placeholders = paramNames.map((_, i) => `$${i + 1}`).join(", ");
    const values = paramNames.map((key) => {
      const v = args[key];
      // jsonb arguments must arrive as JSON text.
      if (key === "p_participants" || key === "p_split_input" || key === "p_extracted_data") {
        return v == null ? null : JSON.stringify(v);
      }
      return (v ?? null) as unknown;
    });
    const rows = await localQueryAsUser<{ result: T }>(
      userId,
      `select public.${name}(${placeholders}) as result`,
      values,
    );
    return rows[0]?.result as T;
  }
  throw new Error(
    "No backend configured: set NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY " +
      "or LOCAL_DEV_DATABASE_URL (see README).",
  );
}

/** The caller's active household (one active household per user, v1). */
export async function getActiveHousehold(
  userId: string,
): Promise<{ householdId: string; name: string; memberId: string } | null> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("household_members")
      .select("id, household_id, households(name)")
      .eq("user_id", userId)
      .eq("status", "active")
      .maybeSingle();
    if (error) throw supabaseError(error.message);
    const row = data as unknown as {
      id: string;
      household_id: string;
      households: { name: string } | null;
    } | null;
    if (!row) return null;
    return {
      householdId: row.household_id,
      name: row.households?.name ?? "",
      memberId: row.id,
    };
  }
  if (mode === "local") {
    const rows = await localQuery<{
      household_id: string;
      name: string;
      member_id: string;
    }>(
      `select hm.household_id, h.name, hm.id as member_id
         from public.household_members hm
         join public.households h on h.id = hm.household_id
        where hm.user_id = $1 and hm.status = 'active'`,
      [userId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      householdId: row.household_id,
      name: row.name,
      memberId: row.member_id,
    };
  }
  return null;
}

/** Household + members + categories + saved groups for the app shell. */
export async function getHouseholdData(
  userId: string,
): Promise<HouseholdData | null> {
  const household = await getActiveHousehold(userId);
  if (!household) return null;
  const { householdId } = household;
  const mode = getBackendMode();

  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const [membersRes, categoriesRes, groupsRes, groupMembersRes] =
      await Promise.all([
        supabase
          .from("household_members")
          .select("id, user_id, status, joined_at, left_at, profiles(display_name, upi_id)")
          .eq("household_id", householdId)
          .order("joined_at", { ascending: true }),
        supabase
          .from("categories")
          .select("id, name, icon, color, sort_order")
          .eq("household_id", householdId)
          .is("archived_at", null)
          .order("sort_order", { ascending: true }),
        supabase
          .from("participant_groups")
          .select("id, name")
          .eq("household_id", householdId)
          .is("archived_at", null)
          .order("created_at", { ascending: true }),
        supabase
          .from("participant_group_members")
          .select("participant_group_id, household_member_id")
          .eq("household_id", householdId),
      ]);
    for (const r of [membersRes, categoriesRes, groupsRes, groupMembersRes]) {
      if (r.error) throw supabaseError(r.error.message);
    }
    const members = (membersRes.data as unknown as Array<{
      id: string;
      user_id: string;
      status: string;
      joined_at: string;
      left_at: string | null;
      profiles: { display_name: string; upi_id: string | null } | null;
    }>).map((m) => ({
      id: m.id,
      userId: m.user_id,
      displayName: m.profiles?.display_name ?? "Member",
      upiId: m.profiles?.upi_id ?? null,
      status: m.status as "active" | "inactive",
      joinedAt: m.joined_at,
      leftAt: m.left_at,
    }));
    const categories = (categoriesRes.data as unknown as Array<{
      id: string;
      name: string;
      icon: string | null;
      color: string | null;
      sort_order: number;
    }>).map((c) => ({
      id: c.id,
      name: c.name,
      icon: c.icon,
      color: c.color,
      sortOrder: c.sort_order,
    }));
    const groupMembers = groupMembersRes.data as unknown as Array<{
      participant_group_id: string;
      household_member_id: string;
    }>;
    const groups = (groupsRes.data as unknown as Array<{ id: string; name: string }>).map(
      (g) => ({
        id: g.id,
        name: g.name,
        memberIds: groupMembers
          .filter((gm) => gm.participant_group_id === g.id)
          .map((gm) => gm.household_member_id),
      }),
    );
    return { householdId, name: household.name, myMemberId: household.memberId, members, categories, groups };
  }

  if (mode === "local") {
    const [members, categories, groups, groupMembers] = await Promise.all([
      localQuery<{
        id: string;
        user_id: string;
        status: string;
        joined_at: string;
        left_at: string | null;
        display_name: string;
        upi_id: string | null;
      }>(
        `select hm.id, hm.user_id, hm.status, hm.joined_at, hm.left_at, p.display_name, p.upi_id
           from public.household_members hm
           join public.profiles p on p.id = hm.user_id
          where hm.household_id = $1
          order by hm.joined_at asc`,
        [householdId],
      ),
      localQuery<{
        id: string;
        name: string;
        icon: string | null;
        color: string | null;
        sort_order: number;
      }>(
        `select id, name, icon, color, sort_order from public.categories
          where household_id = $1 and archived_at is null
          order by sort_order asc`,
        [householdId],
      ),
      localQuery<{ id: string; name: string }>(
        `select id, name from public.participant_groups
          where household_id = $1 and archived_at is null
          order by created_at asc`,
        [householdId],
      ),
      localQuery<{ participant_group_id: string; household_member_id: string }>(
        `select participant_group_id, household_member_id
           from public.participant_group_members where household_id = $1`,
        [householdId],
      ),
    ]);
    return {
      householdId,
      name: household.name,
      myMemberId: household.memberId,
      members: members.map((m) => ({
        id: m.id,
        userId: m.user_id,
        displayName: m.display_name,
        upiId: m.upi_id,
        status: m.status as "active" | "inactive",
        joinedAt: m.joined_at,
        leftAt: m.left_at,
      })),
      categories: categories.map((c) => ({
        id: c.id,
        name: c.name,
        icon: c.icon,
        color: c.color,
        sortOrder: c.sort_order,
      })),
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        memberIds: groupMembers
          .filter((gm) => gm.participant_group_id === g.id)
          .map((gm) => gm.household_member_id),
      })),
    };
  }
  return null;
}

/**
 * node-postgres returns `date` / `timestamptz` columns as Date
 * objects, while the Supabase JS client returns ISO strings — and the
 * row types promise strings. Normalise here, at the single mapping
 * boundary, so every consumer can rely on strings.
 */
function toISODate(value: string | Date): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value.slice(0, 10);
}

function toISOString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

function toExpenseRow(raw: {
  id: string;
  household_id: string;
  description: string;
  merchant_name: string | null;
  amount_paise: string | number;
  expense_date: string | Date;
  paid_by_member_id: string;
  category_id: string;
  category_name?: string;
  categories?: { name: string } | null;
  split_method: string;
  participant_group_id?: string | null;
  version: number;
  deleted_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
  updated_by: string;
  shares: Array<{
    household_member_id?: string;
    member_id?: string;
    share_paise: string | number;
    allocation_order: number;
    input_basis_points: number | null;
  }>;
}): ExpenseRow {
  return {
    id: raw.id,
    householdId: raw.household_id,
    description: raw.description,
    merchantName: raw.merchant_name,
    amountPaise: Number(raw.amount_paise),
    expenseDate: toISODate(raw.expense_date),
    paidByMemberId: raw.paid_by_member_id,
    categoryId: raw.category_id,
    categoryName: raw.category_name ?? raw.categories?.name ?? "",
    splitMethod: raw.split_method as SplitMethod,
    participantGroupId: raw.participant_group_id ?? null,
    version: raw.version,
    deletedAt: raw.deleted_at ? toISOString(raw.deleted_at) : null,
    createdAt: toISOString(raw.created_at),
    updatedAt: toISOString(raw.updated_at),
    updatedBy: raw.updated_by,
    shares: raw.shares.map((s) => ({
      memberId: s.household_member_id ?? s.member_id ?? "",
      sharePaise: Number(s.share_paise),
      allocationOrder: s.allocation_order,
      inputBasisPoints: s.input_basis_points,
    })),
  };
}

export async function listExpenses(
  householdId: string,
  filters: ExpenseFilters = {},
): Promise<ExpenseRow[]> {
  const mode = getBackendMode();
  let rows: ExpenseRow[] = [];
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("expenses")
      .select("*, categories(name), expense_shares(*)")
      .eq("household_id", householdId)
      .order("expense_date", { ascending: false })
      .order("created_at", { ascending: false });
    if (error) throw supabaseError(error.message);
    rows = (data as unknown as Array<Record<string, unknown>>).map((r) =>
      toExpenseRow({
        ...(r as unknown as Record<string, unknown>),
        shares: ((r.expense_shares as unknown[]) ?? []) as never,
      } as never),
    );
  } else if (mode === "local") {
    const raw = await localQuery<{
      id: string;
      household_id: string;
      description: string;
      merchant_name: string | null;
      amount_paise: string;
      expense_date: string;
      paid_by_member_id: string;
      category_id: string;
      category_name: string;
      split_method: string;
      version: number;
      deleted_at: string | null;
      created_at: string;
      updated_at: string;
      updated_by: string;
      shares: Array<{
        household_member_id: string;
        share_paise: string;
        allocation_order: number;
        input_basis_points: number | null;
      }>;
    }>(
      `select e.*, c.name as category_name,
              coalesce(jsonb_agg(
                jsonb_build_object(
                  'household_member_id', s.household_member_id,
                  'share_paise', s.share_paise,
                  'allocation_order', s.allocation_order,
                  'input_basis_points', s.input_basis_points)
                order by s.allocation_order)
                filter (where s.id is not null), '[]'::jsonb) as shares
         from public.expenses e
         join public.categories c on c.id = e.category_id
         left join public.expense_shares s on s.expense_id = e.id
        where e.household_id = $1
        group by e.id, c.name
        order by e.expense_date desc, e.created_at desc`,
      [householdId],
    );
    rows = raw.map((r) => toExpenseRow(r));
  }

  const search = filters.search?.trim().toLowerCase();
  return rows.filter((e) => {
    if (!filters.includeDeleted && e.deletedAt) return false;
    if (filters.month && !e.expenseDate.startsWith(filters.month)) return false;
    if (filters.categoryIds?.length && !filters.categoryIds.includes(e.categoryId)) return false;
    if (filters.payerMemberId && e.paidByMemberId !== filters.payerMemberId) return false;
    if (filters.participantMemberId && !e.shares.some((s) => s.memberId === filters.participantMemberId)) return false;
    if (filters.splitMethod && e.splitMethod !== filters.splitMethod) return false;
    if (search) {
      const hay = `${e.description} ${e.merchantName ?? ""}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

export async function getExpenseDetail(
  householdId: string,
  expenseId: string,
): Promise<{ expense: ExpenseRow; audit: AuditRow[] } | null> {
  const expenses = await listExpenses(householdId, { includeDeleted: true });
  const expense = expenses.find((e) => e.id === expenseId);
  if (!expense) return null;
  const audit = await getAuditForEntity(householdId, "expense", expenseId);
  return { expense, audit };
}

export async function getAuditForEntity(
  householdId: string,
  entityType: string,
  entityId: string,
): Promise<AuditRow[]> {
  return getAudit(householdId, { entityType, entityId, limit: 50 });
}

export async function getAudit(
  householdId: string,
  opts: { entityType?: string; entityId?: string; limit?: number } = {},
): Promise<AuditRow[]> {
  const mode = getBackendMode();
  const limit = opts.limit ?? 10;
  let raw: Array<{
    id: number;
    actor_user_id: string;
    entity_type: string;
    entity_id: string;
    action: string;
    before_data: unknown;
    after_data: unknown;
    created_at: string;
  }> = [];
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    let q = supabase
      .from("audit_events")
      .select("id, actor_user_id, entity_type, entity_id, action, before_data, after_data, created_at")
      .eq("household_id", householdId)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (opts.entityType) q = q.eq("entity_type", opts.entityType);
    if (opts.entityId) q = q.eq("entity_id", opts.entityId);
    const { data, error } = await q;
    if (error) throw supabaseError(error.message);
    raw = (data as unknown as typeof raw) ?? [];
  } else if (mode === "local") {
    const params: unknown[] = [householdId];
    let sql = `select id, actor_user_id, entity_type, entity_id, action,
                      before_data, after_data, created_at
                 from public.audit_events where household_id = $1`;
    if (opts.entityType) {
      params.push(opts.entityType);
      sql += ` and entity_type = $${params.length}`;
    }
    if (opts.entityId) {
      params.push(opts.entityId);
      sql += ` and entity_id = $${params.length}`;
    }
    sql += ` order by created_at desc limit $${params.length + 1}`;
    params.push(limit);
    raw = await localQuery<typeof raw[number]>(sql, params);
  }
  const actorIds = [...new Set(raw.map((r) => r.actor_user_id))];
  const names = await getDisplayNames(actorIds);
  return raw.map((r) => ({
    id: r.id,
    actorUserId: r.actor_user_id,
    actorName: names.get(r.actor_user_id) ?? "Someone",
    entityType: r.entity_type,
    entityId: r.entity_id,
    action: r.action,
    beforeData: r.before_data,
    afterData: r.after_data,
    createdAt: toISOString(r.created_at as string | Date),
  }));
}

async function getDisplayNames(userIds: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (userIds.length === 0) return names;
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data } = await supabase
      .from("profiles")
      .select("id, display_name")
      .in("id", userIds);
    for (const p of (data as unknown as Array<{ id: string; display_name: string }>) ?? []) {
      names.set(p.id, p.display_name);
    }
  } else if (mode === "local") {
    const rows = await localQuery<{ id: string; display_name: string }>(
      `select id, display_name from public.profiles where id = any($1::uuid[])`,
      [userIds],
    );
    for (const p of rows) names.set(p.id, p.display_name);
  }
  return names;
}

export async function getBalances(
  householdId: string,
): Promise<{ balances: BalanceRow[]; suggestions: SuggestionRow[] }> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const [b, s] = await Promise.all([
      supabase.rpc("household_balances", { p_household_id: householdId }),
      supabase.rpc("settlement_suggestions", { p_household_id: householdId }),
    ]);
    if (b.error) throw supabaseError(b.error.message);
    if (s.error) throw supabaseError(s.error.message);
    return {
      balances: ((b.data as unknown as Array<{ household_member_id: string; net_position_paise: string | number }>) ?? []).map((r) => ({
        memberId: r.household_member_id,
        netPositionPaise: Number(r.net_position_paise),
      })),
      suggestions: ((s.data as unknown as Array<{ from_member_id: string; to_member_id: string; amount_paise: string | number }>) ?? []).map((r) => ({
        fromMemberId: r.from_member_id,
        toMemberId: r.to_member_id,
        amountPaise: Number(r.amount_paise),
      })),
    };
  }
  if (mode === "local") {
    const [balances, suggestions] = await Promise.all([
      localQuery<{ household_member_id: string; net_position_paise: string }>(
        `select * from public.household_balances($1)`,
        [householdId],
      ),
      localQuery<{ from_member_id: string; to_member_id: string; amount_paise: string }>(
        `select * from public.settlement_suggestions($1)`,
        [householdId],
      ),
    ]);
    return {
      balances: balances.map((r) => ({
        memberId: r.household_member_id,
        netPositionPaise: Number(r.net_position_paise),
      })),
      suggestions: suggestions.map((r) => ({
        fromMemberId: r.from_member_id,
        toMemberId: r.to_member_id,
        amountPaise: Number(r.amount_paise),
      })),
    };
  }
  return { balances: [], suggestions: [] };
}

export async function getDraftInstances(
  householdId: string,
  monthStart: string,
): Promise<DraftInstanceRow[]> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("recurring_bill_instances")
      .select("id, amount_paise, due_date, status, split_method, created_expense_id, recurring_bill_templates(name)")
      .eq("household_id", householdId)
      .eq("billing_month", monthStart)
      .order("due_date", { ascending: true });
    if (error) throw supabaseError(error.message);
    return ((data as unknown as Array<{
      id: string;
      amount_paise: string | number;
      due_date: string;
      status: string;
      split_method: string;
      created_expense_id: string | null;
      recurring_bill_templates: { name: string } | null;
    }>) ?? []).map((r) => ({
      id: r.id,
      templateName: r.recurring_bill_templates?.name ?? "Recurring bill",
      amountPaise: Number(r.amount_paise),
      dueDate: toISODate(r.due_date as string | Date),
      status: r.status as DraftInstanceRow["status"],
      splitMethod: r.split_method as SplitMethod,
      createdExpenseId: r.created_expense_id,
    }));
  }
  if (mode === "local") {
    const rows = await localQuery<{
      id: string;
      amount_paise: string;
      due_date: string | Date;
      status: string;
      split_method: string;
      created_expense_id: string | null;
      template_name: string;
    }>(
      `select i.id, i.amount_paise, i.due_date, i.status, i.split_method,
              i.created_expense_id, t.name as template_name
         from public.recurring_bill_instances i
         join public.recurring_bill_templates t on t.id = i.template_id
        where i.household_id = $1 and i.billing_month = $2
        order by i.due_date asc`,
      [householdId, monthStart],
    );
    return rows.map((r) => ({
      id: r.id,
      templateName: r.template_name,
      amountPaise: Number(r.amount_paise),
      dueDate: toISODate(r.due_date),
      status: r.status as DraftInstanceRow["status"],
      splitMethod: r.split_method as SplitMethod,
      createdExpenseId: r.created_expense_id,
    }));
  }
  return [];
}

export async function getBudgets(
  householdId: string,
  monthStart: string,
): Promise<BudgetRow[]> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("budgets")
      .select("id, category_id, cap_paise, categories(name)")
      .eq("household_id", householdId)
      .eq("month", monthStart);
    if (error) throw supabaseError(error.message);
    return ((data as unknown as Array<{
      id: string;
      category_id: string;
      cap_paise: string | number;
      categories: { name: string } | null;
    }>) ?? []).map((r) => ({
      id: r.id,
      categoryId: r.category_id,
      categoryName: r.categories?.name ?? "",
      capPaise: Number(r.cap_paise),
    }));
  }
  if (mode === "local") {
    const rows = await localQuery<{
      id: string;
      category_id: string;
      cap_paise: string;
      category_name: string;
    }>(
      `select b.id, b.category_id, b.cap_paise, c.name as category_name
         from public.budgets b join public.categories c on c.id = b.category_id
        where b.household_id = $1 and b.month = $2`,
      [householdId, monthStart],
    );
    return rows.map((r) => ({
      id: r.id,
      categoryId: r.category_id,
      categoryName: r.category_name,
      capPaise: Number(r.cap_paise),
    }));
  }
  return [];
}

/* ------------------------------------------------------------------ */
/* Phase 6–8 readers                                                   */
/* ------------------------------------------------------------------ */

function toSettlementRow(raw: {
  id: string;
  payer_member_id: string;
  payee_member_id: string;
  amount_paise: string | number;
  settlement_date: string | Date;
  note: string | null;
  version: number;
  deleted_at: string | Date | null;
  created_at: string | Date;
  created_by: string;
}): SettlementRow {
  return {
    id: raw.id,
    payerMemberId: raw.payer_member_id,
    payeeMemberId: raw.payee_member_id,
    amountPaise: Number(raw.amount_paise),
    settlementDate: toISODate(raw.settlement_date),
    note: raw.note,
    version: raw.version,
    deletedAt: raw.deleted_at ? toISOString(raw.deleted_at) : null,
    createdAt: toISOString(raw.created_at),
    createdBy: raw.created_by,
  };
}

/** Recorded settlements, newest first (soft-deleted excluded by default). */
export async function listSettlements(
  householdId: string,
  opts: { includeDeleted?: boolean } = {},
): Promise<SettlementRow[]> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("settlements")
      .select("id, payer_member_id, payee_member_id, amount_paise, settlement_date, note, version, deleted_at, created_at, created_by")
      .eq("household_id", householdId)
      .order("settlement_date", { ascending: false })
      .order("created_at", { ascending: false });
    if (error) throw supabaseError(error.message);
    return ((data as unknown as Parameters<typeof toSettlementRow>[0][]) ?? [])
      .map(toSettlementRow)
      .filter((s) => opts.includeDeleted || !s.deletedAt);
  }
  if (mode === "local") {
    const rows = await localQuery<Parameters<typeof toSettlementRow>[0]>(
      `select id, payer_member_id, payee_member_id, amount_paise, settlement_date,
              note, version, deleted_at, created_at, created_by
         from public.settlements
        where household_id = $1
        order by settlement_date desc, created_at desc`,
      [householdId],
    );
    return rows.map(toSettlementRow).filter((s) => opts.includeDeleted || !s.deletedAt);
  }
  return [];
}

/** All categories including archived (settings needs the full list). */
export async function getCategoriesAll(
  householdId: string,
): Promise<Array<CategoryRow & { archivedAt: string | null }>> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("categories")
      .select("id, name, icon, color, sort_order, archived_at")
      .eq("household_id", householdId)
      .order("sort_order", { ascending: true });
    if (error) throw supabaseError(error.message);
    return ((data as unknown as Array<{
      id: string; name: string; icon: string | null; color: string | null;
      sort_order: number; archived_at: string | null;
    }>) ?? []).map((c) => ({
      id: c.id, name: c.name, icon: c.icon, color: c.color,
      sortOrder: c.sort_order, archivedAt: c.archived_at,
    }));
  }
  if (mode === "local") {
    const rows = await localQuery<{
      id: string; name: string; icon: string | null; color: string | null;
      sort_order: number; archived_at: string | Date | null;
    }>(
      `select id, name, icon, color, sort_order, archived_at from public.categories
        where household_id = $1 order by sort_order asc`,
      [householdId],
    );
    return rows.map((c) => ({
      id: c.id, name: c.name, icon: c.icon, color: c.color,
      sortOrder: c.sort_order,
      archivedAt: c.archived_at ? toISOString(c.archived_at) : null,
    }));
  }
  return [];
}

type TemplateMemberInput = {
  memberId: string;
  allocationOrder: number;
  inputValue: number | null;
};

function parseTemplateMembers(
  raw: Array<{ household_member_id: string; allocation_order: number; input_value: string | number | null }>,
): TemplateMemberInput[] {
  return raw
    .map((m) => ({
      memberId: m.household_member_id,
      allocationOrder: m.allocation_order,
      inputValue: m.input_value == null ? null : Number(m.input_value),
    }))
    .sort((a, b) => a.allocationOrder - b.allocationOrder);
}

/** Recurring templates with their participant snapshot (DATA_MODEL §4.13). */
export async function listTemplates(householdId: string): Promise<RecurringTemplateRow[]> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const [templatesRes, membersRes] = await Promise.all([
      supabase
        .from("recurring_bill_templates")
        .select("id, name, amount_paise, category_id, due_day, split_method, active, categories(name)")
        .eq("household_id", householdId)
        .is("archived_at", null)
        .order("due_day", { ascending: true }),
      supabase
        .from("recurring_bill_template_members")
        .select("template_id, household_member_id, allocation_order, input_value")
        .eq("household_id", householdId),
    ]);
    if (templatesRes.error) throw supabaseError(templatesRes.error.message);
    if (membersRes.error) throw supabaseError(membersRes.error.message);
    const members = (membersRes.data as unknown as Array<{
      template_id: string; household_member_id: string; allocation_order: number;
      input_value: string | number | null;
    }>) ?? [];
    return ((templatesRes.data as unknown as Array<{
      id: string; name: string; amount_paise: string | number; category_id: string;
      due_day: number; split_method: string; active: boolean;
      categories: { name: string } | null;
    }>) ?? []).map((t) => {
      const inputs = parseTemplateMembers(
        members.filter((m) => m.template_id === t.id),
      );
      return {
        id: t.id,
        name: t.name,
        amountPaise: Number(t.amount_paise),
        categoryId: t.category_id,
        categoryName: t.categories?.name ?? "",
        dueDay: t.due_day,
        splitMethod: t.split_method as SplitMethod,
        active: t.active,
        memberIds: inputs.map((m) => m.memberId),
        participantInputs: inputs,
      };
    });
  }
  if (mode === "local") {
    const templates = await localQuery<{
      id: string; name: string; amount_paise: string; category_id: string;
      category_name: string; due_day: number; split_method: string; active: boolean;
    }>(
      `select t.id, t.name, t.amount_paise, t.category_id, c.name as category_name,
              t.due_day, t.split_method, t.active
         from public.recurring_bill_templates t
         join public.categories c on c.id = t.category_id
        where t.household_id = $1 and t.archived_at is null
        order by t.due_day asc`,
      [householdId],
    );
    const members = await localQuery<{
      template_id: string; household_member_id: string; allocation_order: number;
      input_value: string | null;
    }>(
      `select template_id, household_member_id, allocation_order, input_value
         from public.recurring_bill_template_members where household_id = $1`,
      [householdId],
    );
    return templates.map((t) => {
      const inputs = parseTemplateMembers(
        members.filter((m) => m.template_id === t.id),
      );
      return {
        id: t.id,
        name: t.name,
        amountPaise: Number(t.amount_paise),
        categoryId: t.category_id,
        categoryName: t.category_name,
        dueDay: t.due_day,
        splitMethod: t.split_method as SplitMethod,
        active: t.active,
        memberIds: inputs.map((m) => m.memberId),
        participantInputs: inputs,
      };
    });
  }
  return [];
}

/**
 * Idempotent draft generation for a billing month (PRD R14, E4).
 * Scheduler decision (DECISIONS.md): on-demand idempotent call —
 * Bills/Home invoke this before reading instances, so two members
 * opening the app at month start still produce one draft per
 * template (unique (template_id, billing_month) in the DB). A
 * pg_cron job can call the same function in production.
 */
export async function ensureDrafts(userId: string, householdId: string, monthStart: string): Promise<number> {
  try {
    const created = await callRpc<number>(userId, "generate_recurring_drafts", {
      p_household_id: householdId,
      p_billing_month: monthStart,
    });
    return Number(created ?? 0);
  } catch {
    // Draft generation is best-effort on page load: a template whose
    // participants moved out must not break Home/Bills. The error
    // surfaces when the user confirms the draft instead.
    return 0;
  }
}

/** This month's recurring instances with their participant snapshot. */
export async function listInstances(
  householdId: string,
  monthStart: string,
): Promise<RecurringInstanceRow[]> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const [instancesRes, membersRes] = await Promise.all([
      supabase
        .from("recurring_bill_instances")
        .select("id, template_id, billing_month, due_date, status, amount_paise, split_method, created_expense_id, recurring_bill_templates(name, categories(name))")
        .eq("household_id", householdId)
        .eq("billing_month", monthStart)
        .order("due_date", { ascending: true }),
      supabase
        .from("recurring_bill_instance_members")
        .select("instance_id, household_member_id, allocation_order, input_value")
        .eq("household_id", householdId),
    ]);
    if (instancesRes.error) throw supabaseError(instancesRes.error.message);
    if (membersRes.error) throw supabaseError(membersRes.error.message);
    const members = (membersRes.data as unknown as Array<{
      instance_id: string; household_member_id: string; allocation_order: number;
      input_value: string | number | null;
    }>) ?? [];
    return ((instancesRes.data as unknown as Array<{
      id: string; template_id: string; billing_month: string; due_date: string;
      status: string; amount_paise: string | number; split_method: string;
      created_expense_id: string | null;
      recurring_bill_templates: { name: string; categories: { name: string } | null } | null;
    }>) ?? []).map((i) => {
      const inputs = parseTemplateMembers(
        members.filter((m) => m.instance_id === i.id),
      );
      return {
        id: i.id,
        templateId: i.template_id,
        templateName: i.recurring_bill_templates?.name ?? "Recurring bill",
        categoryName: i.recurring_bill_templates?.categories?.name ?? "",
        billingMonth: toISODate(i.billing_month as string | Date),
        dueDate: toISODate(i.due_date as string | Date),
        status: i.status as RecurringInstanceRow["status"],
        amountPaise: Number(i.amount_paise),
        splitMethod: i.split_method as SplitMethod,
        createdExpenseId: i.created_expense_id,
        memberIds: inputs.map((m) => m.memberId),
        participantInputs: inputs,
      };
    });
  }
  if (mode === "local") {
    const instances = await localQuery<{
      id: string; template_id: string; billing_month: string | Date; due_date: string | Date;
      status: string; amount_paise: string; split_method: string;
      created_expense_id: string | null; template_name: string; category_name: string;
    }>(
      `select i.id, i.template_id, i.billing_month, i.due_date, i.status, i.amount_paise,
              i.split_method, i.created_expense_id, t.name as template_name, c.name as category_name
         from public.recurring_bill_instances i
         join public.recurring_bill_templates t on t.id = i.template_id
         join public.categories c on c.id = t.category_id
        where i.household_id = $1 and i.billing_month = $2
        order by i.due_date asc`,
      [householdId, monthStart],
    );
    const members = await localQuery<{
      instance_id: string; household_member_id: string; allocation_order: number;
      input_value: string | null;
    }>(
      `select instance_id, household_member_id, allocation_order, input_value
         from public.recurring_bill_instance_members where household_id = $1`,
      [householdId],
    );
    return instances.map((i) => {
      const inputs = parseTemplateMembers(
        members.filter((m) => m.instance_id === i.id),
      );
      return {
        id: i.id,
        templateId: i.template_id,
        templateName: i.template_name,
        categoryName: i.category_name,
        billingMonth: toISODate(i.billing_month),
        dueDate: toISODate(i.due_date),
        status: i.status as RecurringInstanceRow["status"],
        amountPaise: Number(i.amount_paise),
        splitMethod: i.split_method as SplitMethod,
        createdExpenseId: i.created_expense_id,
        memberIds: inputs.map((m) => m.memberId),
        participantInputs: inputs,
      };
    });
  }
  return [];
}

/** Receipt attachments for one expense (non-deleted only). */
export async function listAttachments(expenseId: string): Promise<AttachmentRow[]> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("expense_attachments")
      .select("id, expense_id, storage_path, original_filename, mime_type, size_bytes, created_at, deleted_at")
      .eq("expense_id", expenseId)
      .is("deleted_at", null)
      .order("created_at", { ascending: true });
    if (error) throw supabaseError(error.message);
    return ((data as unknown as Array<{
      id: string; expense_id: string; storage_path: string; original_filename: string;
      mime_type: string; size_bytes: string | number; created_at: string; deleted_at: string | null;
    }>) ?? []).map((a) => ({
      id: a.id,
      expenseId: a.expense_id,
      storagePath: a.storage_path,
      originalFilename: a.original_filename,
      mimeType: a.mime_type,
      sizeBytes: Number(a.size_bytes),
      createdAt: a.created_at,
      deletedAt: a.deleted_at,
    }));
  }
  if (mode === "local") {
    const rows = await localQuery<{
      id: string; expense_id: string; storage_path: string; original_filename: string;
      mime_type: string; size_bytes: string; created_at: string; deleted_at: string | null;
    }>(
      `select id, expense_id, storage_path, original_filename, mime_type, size_bytes,
              created_at, deleted_at
         from public.expense_attachments
        where expense_id = $1 and deleted_at is null
        order by created_at asc`,
      [expenseId],
    );
    return rows.map((a) => ({
      id: a.id,
      expenseId: a.expense_id,
      storagePath: a.storage_path,
      originalFilename: a.original_filename,
      mimeType: a.mime_type,
      sizeBytes: Number(a.size_bytes),
      createdAt: toISOString(a.created_at),
      deletedAt: a.deleted_at ? toISOString(a.deleted_at) : null,
    }));
  }
  return [];
}

/** One attachment, with its household (for the receipt route's auth check). */
export async function getAttachment(
  attachmentId: string,
): Promise<(AttachmentRow & { householdId: string }) | null> {
  const mode = getBackendMode();
  if (mode === "supabase") {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("expense_attachments")
      .select("id, expense_id, household_id, storage_path, original_filename, mime_type, size_bytes, created_at, deleted_at")
      .eq("id", attachmentId)
      .maybeSingle();
    if (error) throw supabaseError(error.message);
    const a = data as unknown as {
      id: string; expense_id: string; household_id: string; storage_path: string;
      original_filename: string; mime_type: string; size_bytes: string | number;
      created_at: string; deleted_at: string | null;
    } | null;
    if (!a) return null;
    return {
      id: a.id, expenseId: a.expense_id, householdId: a.household_id,
      storagePath: a.storage_path, originalFilename: a.original_filename,
      mimeType: a.mime_type, sizeBytes: Number(a.size_bytes),
      createdAt: a.created_at, deletedAt: a.deleted_at,
    };
  }
  if (mode === "local") {
    const rows = await localQuery<{
      id: string; expense_id: string; household_id: string; storage_path: string;
      original_filename: string; mime_type: string; size_bytes: string;
      created_at: string; deleted_at: string | null;
    }>(
      `select id, expense_id, household_id, storage_path, original_filename, mime_type,
              size_bytes, created_at, deleted_at
         from public.expense_attachments where id = $1`,
      [attachmentId],
    );
    const a = rows[0];
    if (!a) return null;
    return {
      id: a.id, expenseId: a.expense_id, householdId: a.household_id,
      storagePath: a.storage_path, originalFilename: a.original_filename,
      mimeType: a.mime_type, sizeBytes: Number(a.size_bytes),
      createdAt: toISOString(a.created_at),
      deletedAt: a.deleted_at ? toISOString(a.deleted_at) : null,
    };
  }
  return null;
}

/**
 * Month history (PRD §5.8): read-only detail for one IST month.
 * Balances are month-end positions — expenses/settlements dated on or
 * before the month's last day only — computed with the same pure
 * engine as live balances (DATA_MODEL §6, §8).
 */
export async function getMonthHistory(
  householdId: string,
  monthStart: string,
  monthEnd: string,
): Promise<MonthHistory> {
  const { calculateMemberNetPositions } = await import("@/domains/balances");
  const [expenses, settlements] = await Promise.all([
    listExpenses(householdId, { includeDeleted: false }),
    listSettlements(householdId, {}),
  ]);
  const monthExpenses = expenses.filter((e) => e.expenseDate >= monthStart && e.expenseDate <= monthEnd);
  const monthSettlements = settlements.filter((s) => s.settlementDate >= monthStart && s.settlementDate <= monthEnd);
  const upToEndExpenses = expenses.filter((e) => e.expenseDate <= monthEnd);
  const upToEndSettlements = settlements.filter((s) => s.settlementDate <= monthEnd);
  const paidByMember = new Map<string, number>();
  const shareByMember = new Map<string, number>();
  for (const e of monthExpenses) {
    paidByMember.set(e.paidByMemberId, (paidByMember.get(e.paidByMemberId) ?? 0) + e.amountPaise);
    for (const s of e.shares) {
      shareByMember.set(s.memberId, (shareByMember.get(s.memberId) ?? 0) + s.sharePaise);
    }
  }
  const positions = calculateMemberNetPositions(
    upToEndExpenses.map((e) => ({
      paidByMemberId: e.paidByMemberId,
      amountPaise: e.amountPaise,
      shares: e.shares.map((s) => ({ memberId: s.memberId, sharePaise: s.sharePaise })),
    })),
    upToEndSettlements.map((s) => ({
      payerMemberId: s.payerMemberId,
      payeeMemberId: s.payeeMemberId,
      amountPaise: s.amountPaise,
    })),
  );
  return {
    month: monthStart.slice(0, 7),
    monthStart,
    monthEnd,
    totalSpendPaise: monthExpenses.reduce((s, e) => s + e.amountPaise, 0),
    expenseCount: monthExpenses.length,
    settlementCount: monthSettlements.length,
    paidByMember,
    shareByMember,
    balances: [...positions.entries()].map(([memberId, netPositionPaise]) => ({
      memberId,
      netPositionPaise,
    })),
    expenses: monthExpenses,
    settlements: monthSettlements,
  };
}
