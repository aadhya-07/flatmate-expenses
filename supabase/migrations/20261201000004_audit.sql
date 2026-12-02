-- Phase 3 — 0005: audit_events (DATA_MODEL §4.18, §12).
-- Append-only from the application's perspective: ordinary roles get
-- no UPDATE/DELETE grant, and a trigger rejects any UPDATE/DELETE
-- attempt outright (defence in depth).

create table public.audit_events (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  actor_user_id uuid not null references public.profiles (id),
  entity_type text not null check (entity_type in (
    'household', 'household_member', 'household_invite', 'category',
    'participant_group', 'expense', 'settlement',
    'recurring_bill_template', 'recurring_bill_instance', 'budget',
    'expense_attachment', 'receipt_scan_job')),
  entity_id uuid not null,
  action text not null check (action in (
    'created', 'updated', 'deleted', 'restored', 'joined', 'left',
    'confirmed', 'skipped', 'invite_created', 'invite_regenerated')),
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now()
);

create or replace function public.reject_audit_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'Audit events are append-only and cannot be %d.', tg_op
    using errcode = 'P0001';
  return null;
end;
$$;

create trigger audit_events_immutable
  before update or delete on public.audit_events
  for each row execute function public.reject_audit_mutation();

-- Ordinary roles must not be able to update or delete audit rows.
-- Guarded: the anon/authenticated roles exist on Supabase but not in a
-- bare local Postgres used by the test harness.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke update, delete on public.audit_events from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke update, delete on public.audit_events from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke update, delete on public.audit_events from service_role';
  end if;
end $$;

-- Audit trigger for tables written directly by members (categories,
-- groups, budgets, recurring templates). Financial tables are audited
-- explicitly inside their transactional functions instead, so no
-- change is ever audited twice.
create or replace function public.audit_direct_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_household_id uuid;
  v_entity_id uuid;
begin
  if tg_op = 'DELETE' then
    v_household_id := old.household_id;
    v_entity_id := old.id;
    insert into public.audit_events
      (household_id, actor_user_id, entity_type, entity_id, action, before_data)
    values (v_household_id, auth.uid(), tg_argv[0], v_entity_id, 'deleted', to_jsonb(old));
  elsif tg_op = 'INSERT' then
    v_household_id := new.household_id;
    v_entity_id := new.id;
    insert into public.audit_events
      (household_id, actor_user_id, entity_type, entity_id, action, after_data)
    values (v_household_id, auth.uid(), tg_argv[0], v_entity_id, 'created', to_jsonb(new));
  else
    v_household_id := new.household_id;
    v_entity_id := new.id;
    insert into public.audit_events
      (household_id, actor_user_id, entity_type, entity_id, action, before_data, after_data)
    values (v_household_id, auth.uid(), tg_argv[0], v_entity_id, 'updated', to_jsonb(old), to_jsonb(new));
  end if;
  return coalesce(new, old);
end;
$$;

create trigger categories_audit
  after insert or update or delete on public.categories
  for each row execute function public.audit_direct_write('category');
create trigger participant_groups_audit
  after insert or update or delete on public.participant_groups
  for each row execute function public.audit_direct_write('participant_group');
create trigger budgets_audit
  after insert or update or delete on public.budgets
  for each row execute function public.audit_direct_write('budget');
create trigger recurring_templates_audit
  after insert or update or delete on public.recurring_bill_templates
  for each row execute function public.audit_direct_write('recurring_bill_template');
