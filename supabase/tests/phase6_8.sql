-- Phase 6–8 database tests (BUILD_PLAN Phases 6, 7, 8).
-- Run via supabase/tests/reset_and_migrate.sh AFTER phase3.sql, against
-- the same fresh database. test.assert / test.expect_error /
-- test.set_user are defined by phase3.sql and persist in the database;
-- this file sets up its own household/users (new UUIDs) so it is
-- independent of phase3's scenario state.
--
-- Test users (fixed UUIDs, synthetic):
--   aarav  61111111-1111-1111-1111-111111111111  (Flat 6-8 creator)
--   meera  62222222-2222-2222-2222-222222222222
--   rohan  63333333-3333-3333-3333-333333333333
--   outsider 65555555-5555-5555-5555-555555555555 (household B)

\pset pager off
create temp table if not exists ctx68 (k text primary key, v uuid);
create temp table if not exists ctx68_text (k text primary key, v text);
-- RLS section runs as role `authenticated`; temp tables are owned by
-- postgres, so grant access explicitly (same pattern as phase3.sql).
grant all on ctx68, ctx68_text to authenticated;

-- ---------------------------------------------------------------- setup
insert into auth.users (id, email) values
  ('61111111-1111-1111-1111-111111111111', 'aarav68@example.test'),
  ('62222222-2222-2222-2222-222222222222', 'meera68@example.test'),
  ('63333333-3333-3333-3333-333333333333', 'rohan68@example.test'),
  ('65555555-5555-5555-5555-555555555555', 'outsider68@example.test');
insert into public.profiles (id, display_name) values
  ('61111111-1111-1111-1111-111111111111', 'Aarav'),
  ('62222222-2222-2222-2222-222222222222', 'Meera'),
  ('63333333-3333-3333-3333-333333333333', 'Rohan'),
  ('65555555-5555-5555-5555-555555555555', 'Outsider');

select test.set_user('61111111-1111-1111-1111-111111111111');
create temp table tmp_h68 as select * from public.create_household('Flat 6-8');
insert into ctx68 select 'household', out_household_id from tmp_h68;
insert into ctx68_text select 'code', out_invite_code from tmp_h68;
insert into ctx68(k, v)
select 'member_aarav', id from public.household_members
 where household_id = (select v from ctx68 where k = 'household')
   and user_id = '61111111-1111-1111-1111-111111111111';

select test.set_user('62222222-2222-2222-2222-222222222222');
select public.join_household((select v from ctx68_text where k = 'code'));
select test.set_user('63333333-3333-3333-3333-333333333333');
select public.join_household((select v from ctx68_text where k = 'code'));
-- Fixture: members joined mid-November so they are eligible for the
-- December billing month (eligibility compares joined_at to month start).
update public.household_members
set joined_at = '2026-11-15 00:00:00+00'
where household_id = (select v from ctx68 where k = 'household');
insert into ctx68(k, v)
select 'member_meera', id from public.household_members
 where household_id = (select v from ctx68 where k = 'household')
   and user_id = '62222222-2222-2222-2222-222222222222';
insert into ctx68(k, v)
select 'member_rohan', id from public.household_members
 where household_id = (select v from ctx68 where k = 'household')
   and user_id = '63333333-3333-3333-3333-333333333333';
insert into ctx68(k, v)
select 'cat_groceries', id from public.categories
 where household_id = (select v from ctx68 where k = 'household')
   and name = 'Groceries';

-- E1 expense ₹900 equal-all, paid by Aarav → Aarav +60000, Meera −30000, Rohan −30000.
select test.set_user('61111111-1111-1111-1111-111111111111');
insert into ctx68(k, v)
select 'expense', public.create_expense(
  (select v from ctx68 where k = 'household'),
  'Weekly groceries', null, 90000, current_date,
  (select v from ctx68 where k = 'member_aarav'),
  (select v from ctx68 where k = 'cat_groceries'),
  'equal_all',
  jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx68 where k = 'member_aarav'), 'allocation_order', 0),
    jsonb_build_object('member_id', (select v from ctx68 where k = 'member_meera'), 'allocation_order', 1),
    jsonb_build_object('member_id', (select v from ctx68 where k = 'member_rohan'), 'allocation_order', 2)),
  null, null);

-- ============================================================ Phase 7: receipts
-- Attachment happy path + audit event.
insert into ctx68(k, v)
select 'attachment', public.create_expense_attachment(
  (select v from ctx68 where k = 'expense'),
  (select v from ctx68 where k = 'household')::text || '/' ||
    (select v from ctx68 where k = 'expense')::text || '/receipt.jpg',
  'receipt.jpg', 'image/jpeg', 123456);
select test.assert(
  (select count(*) from public.expense_attachments
    where id = (select v from ctx68 where k = 'attachment')) = 1,
  'P7-1 attachment metadata row is created');
select test.assert(
  (select count(*) from public.audit_events
    where entity_type = 'expense_attachment'
      and entity_id = (select v from ctx68 where k = 'attachment')
      and action = 'created') = 1,
  'P7-2 attachment creation writes exactly one audit event');
select test.expect_error(
  format('select public.create_expense_attachment(%L, %L, %L, %L, %L)',
    (select v from ctx68 where k = 'expense'), 'x/y/z.jpg', 'evil.txt', 'text/plain', 100),
  'P7-3 non-image MIME is rejected by the function');
select test.expect_error(
  format('select public.create_expense_attachment(%L, %L, %L, %L, %L)',
    (select v from ctx68 where k = 'expense'), 'x/y/z.jpg', 'big.jpg', 'image/jpeg', 6000000),
  'P7-4 receipt over 5 MB is rejected by the function');

-- Cross-household attachment: outsider's own household + expense.
select test.set_user('65555555-5555-5555-5555-555555555555');
create temp table tmp_hb68 as select * from public.create_household('Flat Other');
insert into ctx68 select 'household_b', out_household_id from tmp_hb68;
insert into ctx68(k, v)
select 'member_outsider', id from public.household_members
 where household_id = (select v from ctx68 where k = 'household_b')
   and user_id = '65555555-5555-5555-5555-555555555555';
-- Same fixture backdate as household A (IST join-date rule, see above).
update public.household_members
set joined_at = '2026-11-15 00:00:00+00'
where household_id = (select v from ctx68 where k = 'household_b');
insert into ctx68(k, v)
select 'cat_b', id from public.categories
 where household_id = (select v from ctx68 where k = 'household_b')
   and name = 'Groceries';
insert into ctx68(k, v)
select 'expense_b', public.create_expense(
  (select v from ctx68 where k = 'household_b'),
  'Other groceries', null, 10000, current_date,
  (select v from ctx68 where k = 'member_outsider'),
  (select v from ctx68 where k = 'cat_b'),
  'equal_all',
  jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx68 where k = 'member_outsider'), 'allocation_order', 0)),
  null, null);
select test.set_user('61111111-1111-1111-1111-111111111111');
select test.expect_error(
  format('select public.create_expense_attachment(%L, %L, %L, %L, %L)',
    (select v from ctx68 where k = 'expense_b'), 'x/y/z.jpg', 'r.jpg', 'image/jpeg', 100),
  'P7-5 a member cannot attach a receipt to another household''s expense');

-- Deleting an attachment does not delete the expense; second delete fails.
select public.delete_expense_attachment((select v from ctx68 where k = 'attachment'));
select test.assert(
  (select deleted_at is not null from public.expense_attachments
    where id = (select v from ctx68 where k = 'attachment')),
  'P7-6 attachment is soft-deleted');
select test.assert(
  (select deleted_at is null from public.expenses
    where id = (select v from ctx68 where k = 'expense')),
  'P7-7 deleting an attachment leaves the expense untouched');
select test.expect_error(
  format('select public.delete_expense_attachment(%L)',
    (select v from ctx68 where k = 'attachment')),
  'P7-8 deleting an already-deleted attachment fails');

-- RLS: outsider sees no attachment rows of household A.
set role authenticated;
select test.set_user('65555555-5555-5555-5555-555555555555');
select test.assert(
  (select count(*) from public.expense_attachments
    where household_id = (select v from ctx68 where k = 'household')) = 0,
  'P7-9 outsider cannot read another household''s attachments via RLS');
reset role;

-- ============================================================ Phase 6: settlements
-- Oversized settlement: Meera owes ₹300, pays ₹400 → Meera +10000, Aarav +20000.
select test.set_user('62222222-2222-2222-2222-222222222222');
insert into ctx68(k, v)
select 'settlement', public.create_settlement(
  (select v from ctx68 where k = 'household'),
  (select v from ctx68 where k = 'member_meera'),
  (select v from ctx68 where k = 'member_aarav'),
  40000, current_date, 'UPI overpay');
select test.assert(
  (select net_position_paise from public.household_balances(
    (select v from ctx68 where k = 'household'))
   where household_member_id = (select v from ctx68 where k = 'member_meera')) = 10000,
  'P6-1 oversized settlement: Meera flips to +₹100.00');
select test.assert(
  (select net_position_paise from public.household_balances(
    (select v from ctx68 where k = 'household'))
   where household_member_id = (select v from ctx68 where k = 'member_aarav')) = 20000,
  'P6-2 oversized settlement: Aarav is now owed ₹200.00');
select test.assert(
  (select sum(net_position_paise) from public.household_balances(
    (select v from ctx68 where k = 'household'))) = 0,
  'P6-3 household still sums to zero after an oversized settlement');
-- Soft delete + restore round-trips the balance.
select public.soft_delete_settlement(
  (select v from ctx68 where k = 'settlement'),
  (select version from public.settlements where id = (select v from ctx68 where k = 'settlement')));
select test.assert(
  (select net_position_paise from public.household_balances(
    (select v from ctx68 where k = 'household'))
   where household_member_id = (select v from ctx68 where k = 'member_meera')) = -30000,
  'P6-4 deleting the settlement restores Meera to −₹300.00');
select public.restore_settlement((select v from ctx68 where k = 'settlement'));
select test.assert(
  (select net_position_paise from public.household_balances(
    (select v from ctx68 where k = 'household'))
   where household_member_id = (select v from ctx68 where k = 'member_meera')) = 10000,
  'P6-5 restoring the settlement restores Meera to +₹100.00');

-- ============================================================ Phase 8: recurring
-- Template Wi-Fi ₹999 equal-all, due day 5.
with t as (
  insert into public.recurring_bill_templates
    (household_id, name, amount_paise, category_id, due_day, split_method, created_by)
  values ((select v from ctx68 where k = 'household'), 'Wi-Fi', 99900,
          (select v from ctx68 where k = 'cat_groceries'), 5, 'equal_all',
          '61111111-1111-1111-1111-111111111111')
  returning id
)
insert into ctx68 select 'template_wifi', id from t;
insert into public.recurring_bill_template_members
  (template_id, household_id, household_member_id, allocation_order)
select (select v from ctx68 where k = 'template_wifi'),
       (select v from ctx68 where k = 'household'), m.v, m.o
from (values
  ((select v from ctx68 where k = 'member_aarav'), 0),
  ((select v from ctx68 where k = 'member_meera'), 1),
  ((select v from ctx68 where k = 'member_rohan'), 2)) as m(v, o);

-- Draft generation is idempotent: two calls, one draft.
select test.assert(
  public.generate_recurring_drafts(
    (select v from ctx68 where k = 'household'), (date_trunc('month', current_date))::date) = 1,
  'P8-1 first draft generation creates one draft');
select test.assert(
  public.generate_recurring_drafts(
    (select v from ctx68 where k = 'household'), (date_trunc('month', current_date))::date) = 0,
  'P8-2 second draft generation creates zero drafts');
insert into ctx68(k, v)
select 'instance_wifi', id from public.recurring_bill_instances
 where template_id = (select v from ctx68 where k = 'template_wifi')
   and billing_month = (date_trunc('month', current_date))::date;

-- Per-instance edit (amount + participants) without touching the template.
select public.update_recurring_instance(
  (select v from ctx68 where k = 'instance_wifi'),
  90000,
  jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx68 where k = 'member_meera'), 'allocation_order', 0),
    jsonb_build_object('member_id', (select v from ctx68 where k = 'member_rohan'), 'allocation_order', 1)));
select test.assert(
  (select amount_paise from public.recurring_bill_instances
    where id = (select v from ctx68 where k = 'instance_wifi')) = 90000,
  'P8-3 instance amount edited to ₹900.00');
select test.assert(
  (select count(*) from public.recurring_bill_instance_members
    where instance_id = (select v from ctx68 where k = 'instance_wifi')) = 2,
  'P8-4 instance participants edited to two members');
select test.assert(
  (select amount_paise from public.recurring_bill_templates
    where id = (select v from ctx68 where k = 'template_wifi')) = 99900,
  'P8-5 template amount is unchanged by the instance edit');

-- Confirm creates exactly one expense (2 shares of ₹450.00); double confirm fails safely.
select test.assert(
  (select public.confirm_recurring_instance(
    (select v from ctx68 where k = 'instance_wifi'),
    (select v from ctx68 where k = 'member_aarav'))) is not null,
  'P8-6 confirming the edited draft creates an expense');
select test.assert(
  (select count(*) from public.expense_shares
    where expense_id = (select created_expense_id from public.recurring_bill_instances
      where id = (select v from ctx68 where k = 'instance_wifi'))) = 2,
  'P8-7 confirmed expense has exactly two shares');
select test.assert(
  (select sum(share_paise) from public.expense_shares
    where expense_id = (select created_expense_id from public.recurring_bill_instances
      where id = (select v from ctx68 where k = 'instance_wifi'))) = 90000,
  'P8-8 confirmed shares sum exactly to ₹900.00');
select test.expect_error(
  format('select public.confirm_recurring_instance(%L, %L)',
    (select v from ctx68 where k = 'instance_wifi'),
    (select v from ctx68 where k = 'member_aarav')),
  'P8-9 double confirmation fails with Already confirmed');
select test.assert(
  (select count(*) from public.expenses e
    join public.recurring_bill_instances i on i.created_expense_id = e.id
    where i.template_id = (select v from ctx68 where k = 'template_wifi')) = 1,
  'P8-10 double confirmation created no second expense');

-- Percentages template: instance edit with bad basis-point total is rejected.
with t as (
  insert into public.recurring_bill_templates
    (household_id, name, amount_paise, category_id, due_day, split_method, created_by)
  values ((select v from ctx68 where k = 'household'), 'Electricity', 100000,
          (select v from ctx68 where k = 'cat_groceries'), 10, 'percentages',
          '61111111-1111-1111-1111-111111111111')
  returning id
)
insert into ctx68 select 'template_elec', id from t;
insert into public.recurring_bill_template_members
  (template_id, household_id, household_member_id, allocation_order, input_value)
select (select v from ctx68 where k = 'template_elec'),
       (select v from ctx68 where k = 'household'), m.v, m.o, m.bp
from (values
  ((select v from ctx68 where k = 'member_aarav'), 0, 5000),
  ((select v from ctx68 where k = 'member_meera'), 1, 3000),
  ((select v from ctx68 where k = 'member_rohan'), 2, 2000)) as m(v, o, bp);
select public.generate_recurring_drafts(
  (select v from ctx68 where k = 'household'), (date_trunc('month', current_date))::date);
insert into ctx68(k, v)
select 'instance_elec', id from public.recurring_bill_instances
 where template_id = (select v from ctx68 where k = 'template_elec')
   and billing_month = (date_trunc('month', current_date))::date;
select test.expect_error(
  format('select public.update_recurring_instance(%L, null, %L)',
    (select v from ctx68 where k = 'instance_elec'),
    jsonb_build_array(
      jsonb_build_object('member_id', (select v from ctx68 where k = 'member_aarav'), 'allocation_order', 0, 'input_value', 6000),
      jsonb_build_object('member_id', (select v from ctx68 where k = 'member_meera'), 'allocation_order', 1, 'input_value', 3000))::text),
  'P8-11 instance edit with percentages totalling 90%% is rejected');
select test.assert(
  (select amount_paise from public.recurring_bill_instances
    where id = (select v from ctx68 where k = 'instance_elec')) = 100000,
  'P8-12 rejected instance edit left the amount unchanged');

-- Skip then restore, then confirm works (second template flow).
select public.skip_recurring_instance((select v from ctx68 where k = 'instance_elec'));
select test.assert(
  (select status from public.recurring_bill_instances
    where id = (select v from ctx68 where k = 'instance_elec')) = 'skipped',
  'P8-13 instance can be skipped');
select test.expect_error(
  format('select public.confirm_recurring_instance(%L, %L)',
    (select v from ctx68 where k = 'instance_elec'),
    (select v from ctx68 where k = 'member_aarav')),
  'P8-14 confirming a skipped instance fails');
select public.restore_recurring_instance((select v from ctx68 where k = 'instance_elec'));
select test.assert(
  (select status from public.recurring_bill_instances
    where id = (select v from ctx68 where k = 'instance_elec')) = 'draft',
  'P8-15 skipped instance restores to draft');

select test.assert(
  (select sum(net_position_paise) from public.household_balances(
    (select v from ctx68 where k = 'household'))) = 0,
  'P8-16 household zero-sum holds after all Phase 6–8 operations');

do $$ begin raise notice 'ALL PHASE 6–8 DATABASE TESTS PASSED'; end $$;
