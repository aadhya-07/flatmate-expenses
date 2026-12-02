-- Phase 3 — 0006: indexes (DATA_MODEL §10).

create index household_members_household_status_idx
  on public.household_members (household_id, status);
create index household_invites_household_revoked_idx
  on public.household_invites (household_id, revoked_at);
create index categories_household_archived_sort_idx
  on public.categories (household_id, archived_at, sort_order);
create index participant_groups_household_archived_idx
  on public.participant_groups (household_id, archived_at);
create index participant_group_members_group_member_idx
  on public.participant_group_members (participant_group_id, household_member_id);

create index expenses_household_date_idx
  on public.expenses (household_id, expense_date desc, id);
create index expenses_household_category_date_idx
  on public.expenses (household_id, category_id, expense_date);
create index expenses_household_payer_date_idx
  on public.expenses (household_id, paid_by_member_id, expense_date);
create index expenses_household_deleted_date_idx
  on public.expenses (household_id, deleted_at, expense_date desc);

create index expense_shares_expense_idx
  on public.expense_shares (expense_id);
create index expense_shares_member_expense_idx
  on public.expense_shares (household_member_id, expense_id);

create index expense_attachments_expense_created_idx
  on public.expense_attachments (expense_id, created_at);

create index settlements_household_date_idx
  on public.settlements (household_id, settlement_date desc, id);
create index settlements_payer_date_idx
  on public.settlements (payer_member_id, settlement_date);
create index settlements_payee_date_idx
  on public.settlements (payee_member_id, settlement_date);

create index budgets_household_category_month_idx
  on public.budgets (household_id, category_id, month);

create index audit_events_household_created_idx
  on public.audit_events (household_id, created_at desc);
create index audit_events_entity_created_idx
  on public.audit_events (entity_type, entity_id, created_at desc);
