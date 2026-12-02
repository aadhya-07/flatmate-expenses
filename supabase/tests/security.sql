-- Phase 9–11 security tests (BUILD_PLAN Phase 11, ARCHITECTURE §14).
-- Run via supabase/tests/reset_and_migrate.sh AFTER phase6_8.sql, against
-- the same fresh database. test.assert / test.expect_error /
-- test.set_user are defined by phase3.sql and persist in the database;
-- this file sets up its own household/users (new UUIDs) so it is
-- independent of earlier scenario state.
--
-- Test users (fixed UUIDs, synthetic):
--   aarav  71111111-1111-1111-1111-111111111111  (Flat 9-11 creator)
--   meera  72222222-2222-2222-2222-222222222222
--   outsider 75555555-5555-5555-5555-555555555555 (household B)

\pset pager off
create temp table if not exists ctx911 (k text primary key, v uuid);
create temp table if not exists ctx911_text (k text primary key, v text);
grant all on ctx911, ctx911_text to authenticated;

-- ---------------------------------------------------------------- setup
insert into auth.users (id, email) values
  ('71111111-1111-1111-1111-111111111111', 'aarav911@example.test'),
  ('72222222-2222-2222-2222-222222222222', 'meera911@example.test'),
  ('75555555-5555-5555-5555-555555555555', 'outsider911@example.test');
insert into public.profiles (id, display_name) values
  ('71111111-1111-1111-1111-111111111111', 'Aarav'),
  ('72222222-2222-2222-2222-222222222222', 'Meera'),
  ('75555555-5555-5555-5555-555555555555', 'Outsider');

select test.set_user('71111111-1111-1111-1111-111111111111');
create temp table tmp_h911 as select * from public.create_household('Flat 9-11');
insert into ctx911 select 'household', out_household_id from tmp_h911;
insert into ctx911_text select 'code', out_invite_code from tmp_h911;
select test.set_user('72222222-2222-2222-2222-222222222222');
select public.join_household((select v from ctx911_text where k = 'code'));
-- Fixture: members joined mid-November so they are eligible for
-- December expenses (same backdating as phase6_8.sql).
update public.household_members
set joined_at = '2026-11-15 00:00:00+00'
where household_id = (select v from ctx911 where k = 'household');

-- One expense + one scan job in household A, as Aarav.
select test.set_user('71111111-1111-1111-1111-111111111111');
insert into ctx911(k, v)
select 'member_aarav', id from public.household_members
 where household_id = (select v from ctx911 where k = 'household')
   and user_id = '71111111-1111-1111-1111-111111111111';
insert into ctx911(k, v)
select 'cat_groceries', id from public.categories
 where household_id = (select v from ctx911 where k = 'household') and name = 'Groceries';
select public.create_expense(
  (select v from ctx911 where k = 'household'),
  'Weekly shop', null, 90000, '2026-12-01',
  (select v from ctx911 where k = 'member_aarav'),
  (select v from ctx911 where k = 'cat_groceries'),
  'equal_all',
  jsonb_build_array(
    jsonb_build_object(
      'member_id', (select v from ctx911 where k = 'member_aarav'),
      'allocation_order', 0, 'input_value', null)),
  null, null
);
insert into ctx911(k, v)
select 'expense', id from public.expenses
 where household_id = (select v from ctx911 where k = 'household') and description = 'Weekly shop';
select public.create_receipt_scan_job(
  'local/' || (select v from ctx911 where k = 'household')::text || '/scans/test.png',
  'test.png', 'image/png', 1234
);
insert into ctx911(k, v)
select 'job', id from public.receipt_scan_jobs
 where household_id = (select v from ctx911 where k = 'household');

-- ------------------------------------------------- S-01: RLS everywhere
select test.assert(
  (select count(*) from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
      and c.relname in (
        'households', 'household_members', 'household_invites', 'profiles',
        'expenses', 'expense_shares', 'expense_attachments', 'receipt_scan_jobs',
        'settlements', 'categories', 'participant_groups', 'budgets',
        'recurring_bill_templates', 'recurring_bill_instances',
        'recurring_bill_instance_members', 'recurring_bill_template_members',
        'audit_events')
      and c.relrowsecurity) = 17,
  'S-01 RLS is enabled on all 17 household-scoped tables');

-- ------------------------------------------- S-02: policies exist
select test.assert(
  (select count(distinct tablename) from pg_policies
    where schemaname = 'public'
      and tablename in (
        'households', 'household_members', 'household_invites', 'profiles',
        'expenses', 'expense_shares', 'expense_attachments', 'receipt_scan_jobs',
        'settlements', 'categories', 'participant_groups', 'budgets',
        'recurring_bill_templates', 'recurring_bill_instances',
        'recurring_bill_instance_members', 'recurring_bill_template_members',
        'audit_events')) = 17,
  'S-02 every household-scoped table has at least one RLS policy');

-- ---------------------------------- S-03: audit log cannot be rewritten
select test.assert(
  not has_table_privilege('authenticated', 'public.audit_events', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.audit_events', 'DELETE')
  and not has_table_privilege('anon', 'public.audit_events', 'UPDATE')
  and not has_table_privilege('anon', 'public.audit_events', 'DELETE'),
  'S-03 authenticated/anon cannot UPDATE or DELETE audit_events');

-- --------------------------- S-04: outsider cannot finish A's scan job
select test.set_user('75555555-5555-5555-5555-555555555555');
select test.expect_error(
  format('select public.complete_receipt_scan_job(%L, %L, %L, %L)',
    (select v from ctx911 where k = 'job'), 'completed', '{}'::jsonb, null),
  'S-04 outsider cannot complete household A scan job');

-- --------------------------- S-05: household_version hides non-members
select test.assert(
  (select public.household_version((select v from ctx911 where k = 'household'))) is null,
  'S-05 household_version returns nothing for a non-member');

-- --------------------------- S-06: household_version works for members
select test.set_user('71111111-1111-1111-1111-111111111111');
select test.assert(
  (select public.household_version((select v from ctx911 where k = 'household'))) ~ '^[0-9a-f]{32}$',
  'S-06 household_version returns a 32-hex hash for a member');

-- --------------------------- S-07: scan job validates MIME and size
select test.expect_error(
  'select public.create_receipt_scan_job(''local/x/scans/a.pdf'', ''a.pdf'', ''application/pdf'', 100)',
  'S-07 scan job rejects a non-image MIME type');
select test.expect_error(
  'select public.create_receipt_scan_job(''local/x/scans/a.png'', ''a.png'', ''image/png'', 99999999)',
  'S-07 scan job rejects an oversized file');

-- --------------------------- S-08: scan completion is single-shot
select public.complete_receipt_scan_job(
  (select v from ctx911 where k = 'job'), 'completed',
  '{"merchant": "TEST MART"}'::jsonb, null);
select test.assert(
  (select status from public.receipt_scan_jobs where id = (select v from ctx911 where k = 'job')) = 'completed',
  'S-08 scan job completes once');
select test.expect_error(
  format('select public.complete_receipt_scan_job(%L, %L, %L, %L)',
    (select v from ctx911 where k = 'job'), 'completed', '{}'::jsonb, null),
  'S-08 a finished scan job cannot be completed again');
select test.expect_error(
  format('select public.complete_receipt_scan_job(%L, %L, %L, %L)',
    (select v from ctx911 where k = 'job'), 'queued', '{}'::jsonb, null),
  'S-08 scan job cannot complete with an invalid status');

-- --------------------------- S-09: scan-before-expense schema shape
select test.assert(
  exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'receipt_scan_jobs'
      and column_name = 'attachment_id' and is_nullable = 'YES')
  and exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'receipt_scan_jobs'
      and column_name = 'storage_path'),
  'S-09 receipt_scan_jobs allows a scan with no attachment yet');

-- --------------------------- S-10: cross-household receipt attach
select test.set_user('75555555-5555-5555-5555-555555555555');
select test.expect_error(
  format('select public.create_expense_attachment(%L, %L, %L, %L, %L)',
    (select v from ctx911 where k = 'expense'), 'local/x/e/y.png', 'y.png', 'image/png', 100),
  'S-10 outsider cannot attach a receipt to household A expense');

-- --------------------------- S-11: RLS blocks cross-household reads
set role authenticated;
select test.set_user('75555555-5555-5555-5555-555555555555');
select test.assert(
  (select count(*) from public.expenses
    where household_id = (select v from ctx911 where k = 'household')) = 0,
  'S-11 outsider cannot read household A expenses via RLS');
select test.assert(
  (select count(*) from public.receipt_scan_jobs
    where household_id = (select v from ctx911 where k = 'household')) = 0,
  'S-11 outsider cannot read household A scan jobs via RLS');
select test.assert(
  (select count(*) from public.expense_attachments
    where household_id = (select v from ctx911 where k = 'household')) = 0,
  'S-11 outsider cannot read household A attachments via RLS');
reset role;

-- --------------------------- S-12: zero-sum still holds
select test.set_user('71111111-1111-1111-1111-111111111111');
select test.assert(
  (select sum(net_position_paise) from public.household_balances(
    (select v from ctx911 where k = 'household'))) = 0,
  'S-12 household zero-sum holds after scan-job operations');

do $$ begin raise notice 'ALL PHASE 9–11 SECURITY TESTS PASSED'; end $$;
