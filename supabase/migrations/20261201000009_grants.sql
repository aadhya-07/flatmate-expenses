-- Phase 3 — 0010: explicit grants (ARCHITECTURE §9).
-- RLS policies alone do not remove broad grants: revoke everything
-- from PUBLIC first, then grant least privilege to `authenticated`.
-- Guarded: the anon/authenticated/service_role roles exist on
-- Supabase but not in a bare local Postgres used by the test harness.

do $$
declare
  r record;
begin
  -- Revoke broad access from PUBLIC on every table in public.
  for r in select tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke all on public.%I from public', r.tablename);
  end loop;
  for r in select viewname from pg_views where schemaname = 'public' loop
    execute format('revoke all on public.%I from public', r.viewname);
  end loop;

  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    -- Reads: every household-scoped table + the balance view.
    execute 'grant select on public.profiles to authenticated';
    execute 'grant select on public.households to authenticated';
    execute 'grant select on public.household_members to authenticated';
    execute 'grant select on public.household_invites to authenticated';
    execute 'grant select on public.expenses to authenticated';
    execute 'grant select on public.expense_shares to authenticated';
    execute 'grant select on public.expense_attachments to authenticated';
    execute 'grant select on public.receipt_scan_jobs to authenticated';
    execute 'grant select on public.settlements to authenticated';
    execute 'grant select on public.recurring_bill_instances to authenticated';
    execute 'grant select on public.recurring_bill_instance_members to authenticated';
    execute 'grant select on public.audit_events to authenticated';
    execute 'grant select on public.member_balances to authenticated';
    -- Direct writes allowed only for configuration tables (see 0007).
    execute 'grant select, insert, update, delete on public.categories to authenticated';
    execute 'grant select, insert, update, delete on public.participant_groups to authenticated';
    execute 'grant select, insert, update, delete on public.participant_group_members to authenticated';
    execute 'grant select, insert, update, delete on public.recurring_bill_templates to authenticated';
    execute 'grant select, insert, update, delete on public.recurring_bill_template_members to authenticated';
    execute 'grant select, insert, update, delete on public.budgets to authenticated';
    -- Profile self-service.
    execute 'grant select, insert, update on public.profiles to authenticated';
    -- Every public function is callable; SECURITY DEFINER functions
    -- enforce their own authorization.
    execute 'grant execute on all functions in schema public to authenticated';
  end if;

  if exists (select 1 from pg_roles where rolname = 'anon') then
    -- Unauthenticated users get nothing on household data.
    execute 'revoke all on all tables in schema public from anon';
  end if;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant all on all tables in schema public to service_role';
    execute 'grant execute on all functions in schema public to service_role';
  end if;
end $$;
