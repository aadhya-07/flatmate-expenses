-- Phase 3 database tests (DATA_MODEL §14, BUILD_PLAN Phase 3).
-- Run via supabase/tests/reset_and_migrate.sh against a FRESH local
-- database: setup_auth_shim.sql -> migrations/*.sql -> this file.
-- Every test either raises NOTICE "PASS: ..." or aborts the run with
-- "ASSERT FAILED: ...". Nothing here is skipped silently.
--
-- Test users (fixed UUIDs, synthetic):
--   aarav  11111111-1111-1111-1111-111111111111  (Flat 4B creator)
--   meera  22222222-2222-2222-2222-222222222222
--   rohan  33333333-3333-3333-3333-333333333333
--   kabir  44444444-4444-4444-4444-444444444444  (joins, then moves out)
--   outsider 55555555-5555-5555-5555-555555555555 (household B)

\pset pager off
create schema if not exists test;
grant usage on schema test to authenticated;
grant execute on all functions in schema test to authenticated;

create or replace function test.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if not p_condition then
    raise exception 'ASSERT FAILED: %', p_message;
  end if;
  raise notice 'PASS: %', p_message;
end $$;

create or replace function test.expect_error(p_sql text, p_label text)
returns void language plpgsql as $$
declare
  v_failed boolean := false;
begin
  begin
    execute p_sql;
  exception when others then
    v_failed := true;
    raise notice 'PASS: % (raised %. %)', p_label, sqlstate, sqlerrm;
  end;
  if not v_failed then
    raise exception 'ASSERT FAILED: % — expected an error but the statement succeeded', p_label;
  end if;
end $$;

create or replace function test.set_user(p_user_id uuid)
returns void language sql as $$
  select set_config('app.current_user_id', coalesce(p_user_id::text, ''), false);
$$;

-- Shared context across sections (ids created by functions).
create temp table if not exists ctx (k text primary key, v uuid);
create temp table if not exists ctx_text (k text primary key, v text);
create temp table if not exists tmp_household (household_id uuid, invite_code text);
create temp table if not exists tmp_expense (expense_id uuid);
create temp table if not exists tmp_settlement (settlement_id uuid);
create temp table if not exists tmp_instance (instance_id uuid);
-- RLS sections run as role `authenticated` in this same session; temp
-- tables are owned by postgres, so grant access explicitly.
grant all on ctx, ctx_text, tmp_household, tmp_expense, tmp_settlement, tmp_instance
  to authenticated;

-- Participant builders (member ids come from ctx).
create or replace function test.parts_eq3()
returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx where k = 'member_aarav'), 'allocation_order', 0),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_meera'), 'allocation_order', 1),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_rohan'), 'allocation_order', 2));
$$;
create or replace function test.parts_eq4()
returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx where k = 'member_aarav'), 'allocation_order', 0),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_meera'), 'allocation_order', 1),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_rohan'), 'allocation_order', 2),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_kabir'), 'allocation_order', 3));
$$;
create or replace function test.parts_bp3(p1 integer, p2 integer, p3 integer)
returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx where k = 'member_aarav'), 'allocation_order', 0, 'input_value', p1),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_meera'), 'allocation_order', 1, 'input_value', p2),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_rohan'), 'allocation_order', 2, 'input_value', p3));
$$;
create or replace function test.parts_custom3(p1 bigint, p2 bigint, p3 bigint)
returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx where k = 'member_aarav'), 'allocation_order', 0, 'input_value', p1),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_meera'), 'allocation_order', 1, 'input_value', p2),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_rohan'), 'allocation_order', 2, 'input_value', p3));
$$;
create or replace function test.parts_custom_mr(p1 bigint, p2 bigint)
returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx where k = 'member_meera'), 'allocation_order', 0, 'input_value', p1),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_rohan'), 'allocation_order', 1, 'input_value', p2));
$$;
create or replace function test.parts_custom_ar(p1 bigint, p2 bigint)
returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx where k = 'member_aarav'), 'allocation_order', 0, 'input_value', p1),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_rohan'), 'allocation_order', 1, 'input_value', p2));
$$;

-- Allocation assertion against expected paise in allocation_order.
create or replace function test.assert_allocation(
  p_amount bigint, p_method text, p_participants jsonb, p_expected bigint[], p_label text)
returns void language plpgsql as $$
declare
  v_actual bigint[];
begin
  select array_agg(share_paise order by allocation_order) into v_actual
  from public.allocate_shares(p_amount, p_method, p_participants);
  perform test.assert(v_actual = p_expected,
    p_label || ' — got ' || coalesce(v_actual::text, 'null'));
end $$;

-- Balance assertion for one household (member key -> expected paise).
create or replace function test.assert_balance(
  p_household_id uuid, p_member_key text, p_expected bigint, p_label text)
returns void language plpgsql as $$
declare
  v_actual bigint;
begin
  select net_position_paise into v_actual
  from public.household_balances(p_household_id)
  where household_member_id = (select v from ctx where k = p_member_key);
  perform test.assert(v_actual = p_expected,
    p_label || ' — got ' || coalesce(v_actual::text, 'null'));
end $$;

create or replace function test.assert_zero_sum(p_household_id uuid, p_label text)
returns void language plpgsql as $$
declare
  v_total bigint;
begin
  select coalesce(sum(net_position_paise), 0) into v_total
  from public.household_balances(p_household_id);
  perform test.assert(v_total = 0, p_label || ' — sum was ' || v_total);
end $$;

-- ---------------------------------------------------------------- setup
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'aarav@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'meera@example.test'),
  ('33333333-3333-3333-3333-333333333333', 'rohan@example.test'),
  ('44444444-4444-4444-4444-444444444444', 'kabir@example.test'),
  ('55555555-5555-5555-5555-555555555555', 'outsider@example.test');
insert into public.profiles (id, display_name) values
  ('11111111-1111-1111-1111-111111111111', 'Aarav Sharma'),
  ('22222222-2222-2222-2222-222222222222', 'Meera Patel'),
  ('33333333-3333-3333-3333-333333333333', 'Rohan'),
  ('44444444-4444-4444-4444-444444444444', 'Kabir'),
  ('55555555-5555-5555-5555-555555555555', 'Outsider');

-- ============================================================ A. Households & invites
select test.set_user('11111111-1111-1111-1111-111111111111');
delete from tmp_household;
insert into tmp_household select * from public.create_household('Flat 4B');
insert into ctx select 'household_a', household_id from tmp_household;
insert into ctx_text select 'code_a', invite_code from tmp_household;

select test.assert(
  (select count(*) from public.households where id = (select v from ctx where k = 'household_a')) = 1,
  'A1 household Flat 4B created');
select test.assert(
  (select count(*) from public.categories
    where household_id = (select v from ctx where k = 'household_a')) = 6,
  'A2 six default categories created with the household');
select test.assert(
  (select count(*) from public.household_members
    where household_id = (select v from ctx where k = 'household_a')
      and user_id = '11111111-1111-1111-1111-111111111111' and status = 'active') = 1,
  'A3 creator is an active member');
select test.assert(
  (select invite_code from tmp_household) ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$',
  'A4 invite code is 8 chars from the PRD alphabet');
select test.assert(
  exists (select 1 from public.household_invites i
          where i.household_id = (select v from ctx where k = 'household_a')
            and i.code_hash = public.hash_invite_code((select invite_code from tmp_household))
            and i.code_hash <> (select invite_code from tmp_household)),
  'A5 only the invite hash is stored, never the raw code');
select test.assert(
  (select count(*) from public.audit_events
    where household_id = (select v from ctx where k = 'household_a')
      and entity_type = 'household' and action = 'created') = 1,
  'A6 exactly one household-created audit event');

-- Meera joins with the code.
select test.set_user('22222222-2222-2222-2222-222222222222');
select test.assert(
  public.join_household((select v from ctx_text where k = 'code_a'))
    = (select v from ctx where k = 'household_a'),
  'A7 Meera joins Flat 4B with the invite code');
select test.assert(
  (select use_count from public.household_invites
    where household_id = (select v from ctx where k = 'household_a')) = 1,
  'A8 invite use_count incremented');

-- Unknown code -> the one generic error.
select test.set_user('55555555-5555-5555-5555-555555555555');
select test.expect_error(
  'select public.join_household(''XXXXXXXX'')',
  'A9 unknown invite code fails');
-- Expired code -> same generic error (insert an expired invite directly).
insert into public.household_invites (household_id, code_hash, created_by, expires_at)
values ((select v from ctx where k = 'household_a'),
        public.hash_invite_code('ABCDEFGH'),
        '11111111-1111-1111-1111-111111111111',
        now() - interval '1 day');
select test.expect_error(
  'select public.join_household(''ABCDEFGH'')',
  'A10 expired invite code fails with the same generic path');

-- Regenerate: old code stops working, new code works (Rohan joins).
select test.set_user('11111111-1111-1111-1111-111111111111');
delete from tmp_household;
insert into tmp_household (household_id, invite_code)
  select (select v from ctx where k = 'household_a'),
         public.regenerate_invite((select v from ctx where k = 'household_a'));
insert into ctx_text select 'code_a2', invite_code from tmp_household
  on conflict (k) do update set v = excluded.v;
select test.assert(
  (select v from ctx_text where k = 'code_a2') <> (select v from ctx_text where k = 'code_a'),
  'A11 regenerated code differs from the original');
select test.set_user('33333333-3333-3333-3333-333333333333');
select test.expect_error(
  format('select public.join_household(%L)', (select v from ctx_text where k = 'code_a')),
  'A12 revoked (old) code no longer works');
select test.assert(
  public.join_household((select v from ctx_text where k = 'code_a2'))
    = (select v from ctx where k = 'household_a'),
  'A13 Rohan joins with the regenerated code');

-- One active household per user.
select test.set_user('11111111-1111-1111-1111-111111111111');
select test.expect_error(
  'select * from public.create_household(''Second Flat'')',
  'A14 creator cannot create a second active household');
-- Outsider creates household B; Meera (already in A) cannot join it.
select test.set_user('55555555-5555-5555-5555-555555555555');
delete from tmp_household;
insert into tmp_household select * from public.create_household('Flat 9C');
insert into ctx select 'household_b', household_id from tmp_household;
insert into ctx_text select 'code_b', invite_code from tmp_household;
select test.set_user('22222222-2222-2222-2222-222222222222');
select test.expect_error(
  format('select public.join_household(%L)', (select v from ctx_text where k = 'code_b')),
  'A15 member of household A cannot join household B');

-- Capacity: household B fills to 10, the 11th member is rejected.
do $$
declare
  i integer;
  v_uid uuid;
  v_code text := (select v from ctx_text where k = 'code_b');
begin
  for i in 1..9 loop
    v_uid := gen_random_uuid();
    insert into auth.users (id, email) values (v_uid, 'extra' || i || '@example.test');
    insert into public.profiles (id, display_name) values (v_uid, 'Extra ' || i);
    perform test.set_user(v_uid);
    perform public.join_household(v_code);
  end loop;
  perform test.assert(
    (select count(*) from public.household_members
      where household_id = (select v from ctx where k = 'household_b') and status = 'active') = 10,
    'A16 household B has 10 active members (capacity)');
  v_uid := gen_random_uuid();
  insert into auth.users (id, email) values (v_uid, 'extra10@example.test');
  insert into public.profiles (id, display_name) values (v_uid, 'Extra 10');
  perform test.set_user(v_uid);
  perform test.expect_error(
    format('select public.join_household(%L)', v_code),
    'A17 11th member rejected at capacity 10');
end $$;

-- Stash member + category ids for household A.
insert into ctx(k, v)
select 'member_aarav', id from public.household_members
 where household_id = (select v from ctx where k = 'household_a')
   and user_id = '11111111-1111-1111-1111-111111111111';
insert into ctx(k, v)
select 'member_meera', id from public.household_members
 where household_id = (select v from ctx where k = 'household_a')
   and user_id = '22222222-2222-2222-2222-222222222222';
insert into ctx(k, v)
select 'member_rohan', id from public.household_members
 where household_id = (select v from ctx where k = 'household_a')
   and user_id = '33333333-3333-3333-3333-333333333333';
insert into ctx(k, v)
select 'member_outsider_b', id from public.household_members
 where household_id = (select v from ctx where k = 'household_b')
   and user_id = '55555555-5555-5555-5555-555555555555';
insert into ctx(k, v)
select 'cat_groceries', id from public.categories
 where household_id = (select v from ctx where k = 'household_a') and name = 'Groceries';
insert into ctx(k, v)
select 'cat_utilities', id from public.categories
 where household_id = (select v from ctx where k = 'household_a') and name = 'Utilities';
insert into ctx(k, v)
select 'cat_b_groceries', id from public.categories
 where household_id = (select v from ctx where k = 'household_b') and name = 'Groceries';

-- ============================================================ B. Expenses & allocation
-- Ledger plan (household A, paise). Balances are re-asserted in §C.
--   E1 ₹900   Aarav pays, equal 3        -> A +60000, M -30000, R -30000
--   E2 ₹100   Meera pays, equal 3        -> M +6667,  A -3334,  R -3333
--   E3 ₹100   Rohan pays, 33.33/33.33/33.34% -> R +6666, A -3333, M -3333
--   E4 ₹850   Aarav pays, custom 300/300/250 -> A +55000, M -30000, R -25000
--   E5 ₹900   Meera pays, custom 450/450 (A,R only) -> M +90000, A -45000, R -45000
select test.set_user('11111111-1111-1111-1111-111111111111');
delete from tmp_expense;
insert into tmp_expense select public.create_expense(
  (select v from ctx where k = 'household_a'),
  'Weekly groceries', 'Nature''s Basket', 90000, public.today_ist(),
  (select v from ctx where k = 'member_aarav'),
  (select v from ctx where k = 'cat_groceries'),
  'equal_all', test.parts_eq3());
insert into ctx select 'expense_e1', expense_id from tmp_expense;
select test.assert(
  (select array_agg(share_paise order by allocation_order)
     from public.expense_shares
     where expense_id = (select v from ctx where k = 'expense_e1'))
    = array[30000::bigint, 30000::bigint, 30000::bigint],
  'B1 equal split ₹900 among 3 is 30000 each');
select test.assert(
  (select version from public.expenses where id = (select v from ctx where k = 'expense_e1')) = 1,
  'B2 new expense starts at version 1');
select test.assert(
  (select count(*) from public.audit_events
    where entity_id = (select v from ctx where k = 'expense_e1') and action = 'created') = 1,
  'B3 exactly one audit event for expense creation');

-- E2: equal split with remainder paise.
select test.set_user('22222222-2222-2222-2222-222222222222');
delete from tmp_expense;
insert into tmp_expense select public.create_expense(
  (select v from ctx where k = 'household_a'),
  'Milk and bread', null, 10000, public.today_ist(),
  (select v from ctx where k = 'member_meera'),
  (select v from ctx where k = 'cat_groceries'),
  'equal_all', test.parts_eq3());
insert into ctx select 'expense_e2', expense_id from tmp_expense;
select test.assert(
  (select array_agg(share_paise order by allocation_order)
     from public.expense_shares
     where expense_id = (select v from ctx where k = 'expense_e2'))
    = array[3334::bigint, 3333::bigint, 3333::bigint],
  'B4 equal split ₹100 among 3 gives the extra paise to allocation_order 0');

-- E3: percentage split with fractional paise.
select test.set_user('33333333-3333-3333-3333-333333333333');
delete from tmp_expense;
insert into tmp_expense select public.create_expense(
  (select v from ctx where k = 'household_a'),
  'Internet top-up', null, 10000, public.today_ist(),
  (select v from ctx where k = 'member_rohan'),
  (select v from ctx where k = 'cat_utilities'),
  'percentages', test.parts_bp3(3333, 3333, 3334));
insert into ctx select 'expense_e3', expense_id from tmp_expense;
select test.assert(
  (select array_agg(share_paise order by allocation_order)
     from public.expense_shares
     where expense_id = (select v from ctx where k = 'expense_e3'))
    = array[3333::bigint, 3333::bigint, 3334::bigint],
  'B5 percentage split ₹100 at 33.33/33.33/33.34% is 3333/3333/3334');

-- E4: custom amounts, exact.
select test.set_user('11111111-1111-1111-1111-111111111111');
delete from tmp_expense;
insert into tmp_expense select public.create_expense(
  (select v from ctx where k = 'household_a'),
  'Kitchen supplies', null, 85000, public.today_ist(),
  (select v from ctx where k = 'member_aarav'),
  (select v from ctx where k = 'cat_groceries'),
  'custom_amounts', test.parts_custom3(30000, 30000, 25000));
insert into ctx select 'expense_e4', expense_id from tmp_expense;

-- E5: payer excluded from participants.
select test.set_user('22222222-2222-2222-2222-222222222222');
delete from tmp_expense;
insert into tmp_expense select public.create_expense(
  (select v from ctx where k = 'household_a'),
  'Dinner for two', null, 90000, public.today_ist(),
  (select v from ctx where k = 'member_meera'),
  (select v from ctx where k = 'cat_groceries'),
  'custom_amounts', test.parts_custom_ar(45000, 45000));
insert into ctx select 'expense_e5', expense_id from tmp_expense;
select test.assert(
  (select count(*) from public.expense_shares
    where expense_id = (select v from ctx where k = 'expense_e5')
      and household_member_id = (select v from ctx where k = 'member_meera')) = 0,
  'B6 payer can be excluded from participants (no share row for Meera)');

-- Cross-household references are rejected.
select test.expect_error(
  format('select public.create_expense(%L, %L, null, 10000, public.today_ist(), %L, %L, %L, %L)',
    (select v from ctx where k = 'household_a'), 'Sneaky expense',
    (select v from ctx where k = 'member_outsider_b'),
    (select v from ctx where k = 'cat_groceries'), 'equal_all',
    (select test.parts_eq3())),
  'B7 payer from another household is rejected');
select test.expect_error(
  format('select public.create_expense(%L, %L, null, 10000, public.today_ist(), %L, %L, %L, %L)',
    (select v from ctx where k = 'household_a'), 'Sneaky category',
    (select v from ctx where k = 'member_aarav'),
    (select v from ctx where k = 'cat_b_groceries'), 'equal_all',
    (select test.parts_eq3())),
  'B8 category from another household is rejected');
select test.expect_error(
  format('select public.create_expense(%L, %L, null, 10000, public.today_ist(), %L, %L, %L, %L)',
    (select v from ctx where k = 'household_a'), 'Sneaky participant',
    (select v from ctx where k = 'member_aarav'),
    (select v from ctx where k = 'cat_groceries'), 'equal_all',
    (select jsonb_build_array(
      jsonb_build_object('member_id', (select v from ctx where k = 'member_aarav'), 'allocation_order', 0),
      jsonb_build_object('member_id', (select v from ctx where k = 'member_outsider_b'), 'allocation_order', 1)))),
  'B9 participant from another household is rejected');

-- Future-dated expense, bad splits, and no partial rows on failure.
select test.expect_error(
  format('select public.create_expense(%L, %L, null, 10000, public.today_ist() + 1, %L, %L, %L, %L)',
    (select v from ctx where k = 'household_a'), 'Tomorrow expense',
    (select v from ctx where k = 'member_aarav'),
    (select v from ctx where k = 'cat_groceries'), 'equal_all',
    (select test.parts_eq3())),
  'B10 future-dated expense is rejected');
select test.expect_error(
  format('select public.create_expense(%L, %L, null, 85000, public.today_ist(), %L, %L, %L, %L)',
    (select v from ctx where k = 'household_a'), 'Custom mismatch',
    (select v from ctx where k = 'member_aarav'),
    (select v from ctx where k = 'cat_groceries'), 'custom_amounts',
    (select test.parts_custom3(30000, 30000, 24000))),
  'B11 custom shares that do not total the amount are rejected');
do $$
declare
  v_exp_before bigint;
  v_shares_before bigint;
begin
  select count(*) into v_exp_before from public.expenses;
  select count(*) into v_shares_before from public.expense_shares;
  perform test.expect_error(
    format('select public.create_expense(%L, %L, null, 85000, public.today_ist(), %L, %L, %L, %L)',
      (select v from ctx where k = 'household_a'), 'Custom mismatch 2',
      (select v from ctx where k = 'member_aarav'),
      (select v from ctx where k = 'cat_groceries'), 'custom_amounts',
      (select test.parts_custom3(30000, 30000, 24000))),
    'B12 failed insert raises');
  perform test.assert(
    (select count(*) from public.expenses) = v_exp_before
    and (select count(*) from public.expense_shares) = v_shares_before,
    'B13 failed expense insert leaves no partial rows');
end $$;
select test.expect_error(
  format('select public.create_expense(%L, %L, null, 10000, public.today_ist(), %L, %L, %L, %L)',
    (select v from ctx where k = 'household_a'), 'Bad percentages',
    (select v from ctx where k = 'member_aarav'),
    (select v from ctx where k = 'cat_groceries'), 'percentages',
    (select test.parts_bp3(3333, 3333, 3333))),
  'B14 percentages not totalling 10000 basis points are rejected');

-- Archived category cannot be used for new expenses.
insert into public.categories (household_id, name, icon, color, sort_order, created_by)
values ((select v from ctx where k = 'household_a'), 'TestArchived', null, null, 99,
        '11111111-1111-1111-1111-111111111111');
update public.categories set archived_at = now()
 where household_id = (select v from ctx where k = 'household_a') and name = 'TestArchived';
select test.expect_error(
  format('select public.create_expense(%L, %L, null, 10000, public.today_ist(), %L, %L, %L, %L)',
    (select v from ctx where k = 'household_a'), 'Archived category',
    (select v from ctx where k = 'member_aarav'),
    (select id from public.categories
      where household_id = (select v from ctx where k = 'household_a') and name = 'TestArchived'),
    'equal_all', (select test.parts_eq3())),
  'B15 archived category is rejected for new expenses');

-- Edit E2: stale version conflicts; correct version succeeds and
-- rewrites the share snapshot (₹100 -> ₹120 equal 3 = 4000 each).
select test.set_user('22222222-2222-2222-2222-222222222222');
select test.expect_error(
  format('select public.update_expense(%L, 99, %L, null, 12000, public.today_ist(), %L, %L, %L, %L)',
    (select v from ctx where k = 'expense_e2'), 'Milk and bread (edited)',
    (select v from ctx where k = 'member_meera'),
    (select v from ctx where k = 'cat_groceries'), 'equal_all',
    (select test.parts_eq3())),
  'B16 concurrent edit with a stale version returns a conflict');
select public.update_expense(
  (select v from ctx where k = 'expense_e2'), 1,
  'Milk and bread (edited)', null, 12000, public.today_ist(),
  (select v from ctx where k = 'member_meera'),
  (select v from ctx where k = 'cat_groceries'),
  'equal_all', test.parts_eq3());
select test.assert(
  (select version from public.expenses where id = (select v from ctx where k = 'expense_e2')) = 2,
  'B17 successful edit bumps the version to 2');
select test.assert(
  (select array_agg(share_paise order by allocation_order)
     from public.expense_shares
     where expense_id = (select v from ctx where k = 'expense_e2'))
    = array[4000::bigint, 4000::bigint, 4000::bigint],
  'B18 edited shares are recomputed (₹120 equal 3 = 4000 each)');
select test.assert(
  (select count(*) from public.audit_events
    where entity_id = (select v from ctx where k = 'expense_e2') and action = 'updated') = 1,
  'B19 edit writes a before/after audit event');

-- Soft delete then restore E2.
select public.soft_delete_expense(
  (select v from ctx where k = 'expense_e2'), 2);
select test.assert(
  (select deleted_at is not null from public.expenses
    where id = (select v from ctx where k = 'expense_e2')),
  'B20 expense soft-deletes');
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_aarav', 66667,
  'B21 balances exclude the deleted expense (Aarav)');
select public.restore_expense((select v from ctx where k = 'expense_e2'));
select test.assert(
  (select deleted_at is null from public.expenses
    where id = (select v from ctx where k = 'expense_e2')),
  'B22 expense restores');
select test.assert(
  (select count(*) from public.audit_events
    where entity_id = (select v from ctx where k = 'expense_e2')) = 4,
  'B23 E2 has exactly 4 audit events (created, updated, deleted, restored)');

-- ============================================================ C. Balances & settlements
-- Expected after E1–E5 with E2 edited to ₹120:
--   Aarav  62667, Meera 34667, Rohan -97334 (sum 0)
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_aarav', 62667,
  'C1 Aarav net position after E1–E5');
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_meera', 34667,
  'C2 Meera net position after E1–E5');
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_rohan', -97334,
  'C3 Rohan net position after E1–E5');
select test.assert_zero_sum(
  (select v from ctx where k = 'household_a'),
  'C4 household net positions sum to exactly 0');

-- Settlement suggestions (greedy, largest debtor first, then largest
-- creditor): Rohan owes 97334; Aarav is owed 62667, Meera 34667.
select test.assert(
  (select count(*) from public.settlement_suggestions(
    (select v from ctx where k = 'household_a'))) = 2,
  'C5a two suggested transfers settle the household');
select test.assert(
  exists (select 1 from public.settlement_suggestions(
            (select v from ctx where k = 'household_a'))
          where from_member_id = (select v from ctx where k = 'member_rohan')
            and to_member_id = (select v from ctx where k = 'member_aarav')
            and amount_paise = 62667),
  'C5b first suggestion: Rohan pays Aarav 62667 (largest creditor first)');
select test.assert(
  exists (select 1 from public.settlement_suggestions(
            (select v from ctx where k = 'household_a'))
          where from_member_id = (select v from ctx where k = 'member_rohan')
            and to_member_id = (select v from ctx where k = 'member_meera')
            and amount_paise = 34667),
  'C5c second suggestion: Rohan pays Meera 34667');
select test.assert(
  (select (from_member_id, to_member_id, amount_paise)
     from public.settlement_suggestions((select v from ctx where k = 'household_a'))
     limit 1)
    = ((select v from ctx where k = 'member_rohan'),
       (select v from ctx where k = 'member_aarav'), 62667::bigint),
  'C5d suggestions are emitted largest-creditor first');

-- S1: Rohan pays Aarav ₹300. S2: Meera pays Aarav ₹400 (oversized).
select test.set_user('33333333-3333-3333-3333-333333333333');
delete from tmp_settlement;
insert into tmp_settlement select public.create_settlement(
  (select v from ctx where k = 'household_a'),
  (select v from ctx where k = 'member_rohan'),
  (select v from ctx where k = 'member_aarav'),
  30000, public.today_ist(), 'UPI #98421');
insert into ctx select 'settlement_s1', settlement_id from tmp_settlement;
select test.assert(
  (select count(*) from public.audit_events
    where entity_id = (select v from ctx where k = 'settlement_s1') and action = 'created') = 1,
  'C6 exactly one audit event for settlement creation');
select test.set_user('22222222-2222-2222-2222-222222222222');
delete from tmp_settlement;
insert into tmp_settlement select public.create_settlement(
  (select v from ctx where k = 'household_a'),
  (select v from ctx where k = 'member_meera'),
  (select v from ctx where k = 'member_aarav'),
  40000, public.today_ist(), 'Cash (oversized)');
insert into ctx select 'settlement_s2', settlement_id from tmp_settlement;
-- After S1+S2: Aarav -7333, Meera 74667, Rohan -67334.
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_aarav', -7333,
  'C7 oversized settlement is allowed and flips Aarav negative');
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_meera', 74667,
  'C8 Meera net after oversized settlement');
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_rohan', -67334,
  'C9 Rohan net after settlements');
select test.assert_zero_sum(
  (select v from ctx where k = 'household_a'),
  'C10 zero-sum holds after settlements');

-- Settlement validation.
select test.expect_error(
  format('select public.create_settlement(%L, %L, %L, 10000, public.today_ist(), null)',
    (select v from ctx where k = 'household_a'),
    (select v from ctx where k = 'member_aarav'),
    (select v from ctx where k = 'member_aarav')),
  'C11 settlement with the same payer and payee is rejected');
select test.expect_error(
  format('select public.create_settlement(%L, %L, %L, 10000, public.today_ist() + 1, null)',
    (select v from ctx where k = 'household_a'),
    (select v from ctx where k = 'member_meera'),
    (select v from ctx where k = 'member_aarav')),
  'C12 future-dated settlement is rejected');
select test.expect_error(
  format('select public.create_settlement(%L, %L, %L, 10000, public.today_ist(), null)',
    (select v from ctx where k = 'household_a'),
    (select v from ctx where k = 'member_outsider_b'),
    (select v from ctx where k = 'member_aarav')),
  'C13 settlement counterparty from another household is rejected');

-- Soft delete + restore a settlement; balances move with it.
select test.set_user('33333333-3333-3333-3333-333333333333');
select public.soft_delete_settlement(
  (select v from ctx where k = 'settlement_s1'), 1);
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_rohan', -97334,
  'C14 deleting S1 returns Rohan to his pre-settlement position');
select public.restore_settlement((select v from ctx where k = 'settlement_s1'));
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_rohan', -67334,
  'C15 restoring S1 re-applies it');

-- ============================================================ D. Member lifecycle (Kabir)
select test.set_user('44444444-4444-4444-4444-444444444444');
select test.assert(
  public.join_household((select v from ctx_text where k = 'code_a2'))
    = (select v from ctx where k = 'household_a'),
  'D1 Kabir joins Flat 4B');
insert into ctx(k, v)
select 'member_kabir', id from public.household_members
 where household_id = (select v from ctx where k = 'household_a')
   and user_id = '44444444-4444-4444-4444-444444444444';
-- E7: ₹600, Aarav pays, equal among all 4 active members.
select test.set_user('11111111-1111-1111-1111-111111111111');
delete from tmp_expense;
insert into tmp_expense select public.create_expense(
  (select v from ctx where k = 'household_a'),
  'House cleaning', null, 60000, public.today_ist(),
  (select v from ctx where k = 'member_aarav'),
  (select v from ctx where k = 'cat_groceries'),
  'equal_all', test.parts_eq4());
insert into ctx select 'expense_e7', expense_id from tmp_expense;
select test.assert(
  (select count(*) from public.expense_shares
    where expense_id = (select v from ctx where k = 'expense_e7')) = 4,
  'D2 new member is included in equal_all splits');
-- Kabir leaves; history is preserved.
select test.set_user('44444444-4444-4444-4444-444444444444');
select public.leave_household((select v from ctx where k = 'household_a'));
select test.assert(
  (select status = 'inactive' and left_at is not null
     from public.household_members
     where id = (select v from ctx where k = 'member_kabir')),
  'D3 Kabir is inactive with a leave date');
select test.assert(
  (select count(*) from public.expense_shares
    where expense_id = (select v from ctx where k = 'expense_e7')
      and household_member_id = (select v from ctx where k = 'member_kabir')
      and share_paise = 15000) = 1,
  'D4 leaving does not rewrite historical shares');
-- Former member cannot create new expenses...
select test.expect_error(
  format('select public.create_expense(%L, %L, null, 10000, public.today_ist(), %L, %L, %L, %L)',
    (select v from ctx where k = 'household_a'), 'Kabir tries',
    (select v from ctx where k = 'member_kabir'),
    (select v from ctx where k = 'cat_groceries'), 'equal_all',
    (select test.parts_eq3())),
  'D5 former member cannot create new expenses');
-- ...but can still settle their historical balance (Kabir pays Aarav ₹150).
select test.set_user('11111111-1111-1111-1111-111111111111');
delete from tmp_settlement;
insert into tmp_settlement select public.create_settlement(
  (select v from ctx where k = 'household_a'),
  (select v from ctx where k = 'member_kabir'),
  (select v from ctx where k = 'member_aarav'),
  15000, public.today_ist(), 'Settling up after moving out');
-- After E7 + Kabir settlement: Aarav 22667, Meera 59667, Rohan -82334, Kabir 0.
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_aarav', 22667,
  'D6 Aarav net after Kabir settles');
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_kabir', 0,
  'D7 Kabir is fully settled but still appears in balances');
select test.assert_zero_sum(
  (select v from ctx where k = 'household_a'),
  'D8 zero-sum holds with an inactive historical member');

-- ============================================================ E. Recurring bills
-- Templates are written directly by active members (RLS write path);
-- drafts and confirmation go through functions.
set role authenticated;
select test.set_user('11111111-1111-1111-1111-111111111111');
create temp table if not exists tmp_template (template_id uuid);
grant all on tmp_template to authenticated;
delete from tmp_template;
with t as (
  insert into public.recurring_bill_templates
    (household_id, name, amount_paise, category_id, due_day, split_method, created_by)
  values ((select v from ctx where k = 'household_a'), 'Airtel Wi-Fi & Fiber', 99900,
          (select v from ctx where k = 'cat_utilities'), 5, 'equal_all',
          '11111111-1111-1111-1111-111111111111')
  returning id
)
insert into tmp_template select id from t;
insert into ctx select 'template_wifi', template_id from tmp_template;
insert into public.recurring_bill_template_members
  (template_id, household_id, household_member_id, allocation_order)
select (select v from ctx where k = 'template_wifi'),
       (select v from ctx where k = 'household_a'), m.v, m.o
from (values
  ((select v from ctx where k = 'member_aarav'), 0),
  ((select v from ctx where k = 'member_meera'), 1),
  ((select v from ctx where k = 'member_rohan'), 2)) as m(v, o);
select test.assert(
  (select count(*) from public.recurring_bill_templates
    where id = (select v from ctx where k = 'template_wifi')) = 1,
  'E1 active member can create a recurring template directly');

-- Draft generation is idempotent.
select test.assert(
  public.generate_recurring_drafts(
    (select v from ctx where k = 'household_a'), date '2026-12-01') = 1,
  'E2 first draft generation creates 1 draft');
select test.assert(
  public.generate_recurring_drafts(
    (select v from ctx where k = 'household_a'), date '2026-12-01') = 0,
  'E3 second draft generation creates 0 drafts (idempotent)');
insert into ctx(k, v)
select 'instance_wifi', id from public.recurring_bill_instances
 where template_id = (select v from ctx where k = 'template_wifi')
   and billing_month = date '2026-12-01';
select test.assert(
  (select due_date from public.recurring_bill_instances
    where id = (select v from ctx where k = 'instance_wifi')) = date '2026-12-05',
  'E4 draft due date is the 5th of the billing month');
select test.assert(
  (select count(*) from public.recurring_bill_instance_members
    where instance_id = (select v from ctx where k = 'instance_wifi')) = 3,
  'E5 draft snapshots the template participants');

-- Confirm once: exactly one expense. Confirm again: 'Already confirmed'.
select test.assert(
  (select public.confirm_recurring_instance(
     (select v from ctx where k = 'instance_wifi'),
     (select v from ctx where k = 'member_aarav'))) is not null,
  'E6 confirming a draft creates an expense');
select test.assert(
  (select count(*) from public.expenses e
    join public.recurring_bill_instances i on i.created_expense_id = e.id
    where i.template_id = (select v from ctx where k = 'template_wifi')) = 1,
  'E7 exactly one expense exists for the Wi-Fi template');
select test.assert(
  (select array_agg(share_paise order by allocation_order)
     from public.expense_shares
     where expense_id = (select created_expense_id from public.recurring_bill_instances
                          where id = (select v from ctx where k = 'instance_wifi')))
    = array[33300::bigint, 33300::bigint, 33300::bigint],
  'E8 confirmed expense splits ₹999 equally (33300 each)');
select test.expect_error(
  format('select public.confirm_recurring_instance(%L, %L)',
    (select v from ctx where k = 'instance_wifi'),
    (select v from ctx where k = 'member_aarav')),
  'E9 duplicate confirmation fails with Already confirmed');
select test.assert(
  (select count(*) from public.expenses e
    join public.recurring_bill_instances i on i.created_expense_id = e.id
    where i.template_id = (select v from ctx where k = 'template_wifi')) = 1,
  'E10 duplicate confirmation created no second expense');

-- Second template: skip, then confirm fails; restore, then confirm works.
delete from tmp_template;
with t as (
  insert into public.recurring_bill_templates
    (household_id, name, amount_paise, category_id, due_day, split_method, created_by)
  values ((select v from ctx where k = 'household_a'), 'BESCOM Electricity', 240000,
          (select v from ctx where k = 'cat_utilities'), 10, 'equal_all',
          '11111111-1111-1111-1111-111111111111')
  returning id
)
insert into tmp_template select id from t;
insert into ctx select 'template_elec', template_id from tmp_template;
insert into public.recurring_bill_template_members
  (template_id, household_id, household_member_id, allocation_order)
select (select v from ctx where k = 'template_elec'),
       (select v from ctx where k = 'household_a'), m.v, m.o
from (values
  ((select v from ctx where k = 'member_aarav'), 0),
  ((select v from ctx where k = 'member_meera'), 1),
  ((select v from ctx where k = 'member_rohan'), 2)) as m(v, o);
select test.assert(
  public.generate_recurring_drafts(
    (select v from ctx where k = 'household_a'), date '2026-12-01') = 1,
  'E11 only the new template generates a draft on the second call');
insert into ctx(k, v)
select 'instance_elec', id from public.recurring_bill_instances
 where template_id = (select v from ctx where k = 'template_elec')
   and billing_month = date '2026-12-01';
select public.skip_recurring_instance((select v from ctx where k = 'instance_elec'));
select test.assert(
  (select status from public.recurring_bill_instances
    where id = (select v from ctx where k = 'instance_elec')) = 'skipped',
  'E12 instance skips for the month');
select test.expect_error(
  format('select public.confirm_recurring_instance(%L, %L)',
    (select v from ctx where k = 'instance_elec'),
    (select v from ctx where k = 'member_aarav')),
  'E13 confirming a skipped instance fails');
select public.restore_recurring_instance((select v from ctx where k = 'instance_elec'));
select test.assert(
  public.confirm_recurring_instance(
    (select v from ctx where k = 'instance_elec'),
    (select v from ctx where k = 'member_aarav')) is not null,
  'E14 restored instance confirms and creates its expense');

-- Template including moved-out Kabir: confirmation requires review.
delete from tmp_template;
with t as (
  insert into public.recurring_bill_templates
    (household_id, name, amount_paise, category_id, due_day, split_method, created_by)
  values ((select v from ctx where k = 'household_a'), 'Maid & Cook', 650000,
          (select v from ctx where k = 'cat_groceries'), 1, 'equal_all',
          '11111111-1111-1111-1111-111111111111')
  returning id
)
insert into tmp_template select id from t;
insert into ctx select 'template_maid', template_id from tmp_template;
insert into public.recurring_bill_template_members
  (template_id, household_id, household_member_id, allocation_order)
select (select v from ctx where k = 'template_maid'),
       (select v from ctx where k = 'household_a'), m.v, m.o
from (values
  ((select v from ctx where k = 'member_aarav'), 0),
  ((select v from ctx where k = 'member_meera'), 1),
  ((select v from ctx where k = 'member_rohan'), 2),
  ((select v from ctx where k = 'member_kabir'), 3)) as m(v, o);
select test.assert(
  public.generate_recurring_drafts(
    (select v from ctx where k = 'household_a'), date '2026-12-01') = 1,
  'E15 maid template generates its draft');
insert into ctx(k, v)
select 'instance_maid', id from public.recurring_bill_instances
 where template_id = (select v from ctx where k = 'template_maid')
   and billing_month = date '2026-12-01';
select test.expect_error(
  format('select public.confirm_recurring_instance(%L, %L)',
    (select v from ctx where k = 'instance_maid'),
    (select v from ctx where k = 'member_aarav')),
  'E16 confirming with a moved-out participant fails for review');
select test.assert(
  (select created_expense_id from public.recurring_bill_instances
    where id = (select v from ctx where k = 'instance_maid')) is null,
  'E17 failed confirmation created no expense');
reset role;

-- Final ledger after Wi-Fi ₹999 + Electricity ₹2400 (both Aarav pays,
-- equal 3): Aarav 249267, Meera -53633, Rohan -195634, Kabir 0.
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_aarav', 249267,
  'E18 final Aarav position');
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_meera', -53633,
  'E19 final Meera position');
select test.assert_balance(
  (select v from ctx where k = 'household_a'), 'member_rohan', -195634,
  'E20 final Rohan position');
select test.assert_zero_sum(
  (select v from ctx where k = 'household_a'),
  'E21 final zero-sum holds after recurring confirmations');
select test.assert(
  (select count(*) from public.settlement_suggestions(
    (select v from ctx where k = 'household_a'))) = 2,
  'E22 two suggested transfers settle the final household');

-- ============================================================ F. RLS isolation
-- A receipt object for household A (inserted as superuser, bypassing RLS).
insert into storage.objects (bucket_id, name, owner)
values ('receipts',
  (select v from ctx where k = 'household_a')::text || '/'
    || (select v from ctx where k = 'expense_e1')::text || '/receipt.jpg',
  '11111111-1111-1111-1111-111111111111');

set role authenticated;
-- Outsider (member of household B only) sees nothing of household A.
select test.set_user('55555555-5555-5555-5555-555555555555');
select test.assert(
  (select count(*) from public.expenses
    where household_id = (select v from ctx where k = 'household_a')) = 0,
  'F1 outsider cannot read household A expenses');
select test.assert(
  (select count(*) from public.households
    where id = (select v from ctx where k = 'household_a')) = 0,
  'F2 outsider cannot read household A itself');
select test.assert(
  (select count(*) from public.audit_events
    where household_id = (select v from ctx where k = 'household_a')) = 0,
  'F3 outsider cannot read household A audit history');
select test.assert(
  (select count(*) from storage.objects where bucket_id = 'receipts') = 0,
  'F4 outsider cannot read household A receipts by path');
select test.assert(
  (select count(*) from public.households
    where id = (select v from ctx where k = 'household_b')) = 1,
  'F5 outsider CAN read their own household B');
select test.expect_error(
  'insert into public.expenses (household_id, description, amount_paise, expense_date, paid_by_member_id, category_id, split_method, created_by, updated_by) values (''00000000-0000-0000-0000-000000000000'', ''x'', 100, current_date, ''00000000-0000-0000-0000-000000000000'', ''00000000-0000-0000-0000-000000000000'', ''equal_all'', ''55555555-5555-5555-5555-555555555555'', ''55555555-5555-5555-5555-555555555555'')',
  'F6 direct expense insert is blocked (no write policy, SELECT-only grant)');
select test.expect_error(
  'insert into public.settlements (household_id, payer_member_id, payee_member_id, amount_paise, settlement_date, created_by) values (''00000000-0000-0000-0000-000000000000'', ''00000000-0000-0000-0000-000000000000'', ''00000000-0000-0000-0000-000000000000'', 100, current_date, ''55555555-5555-5555-5555-555555555555'')',
  'F7 direct settlement insert is blocked');
select test.expect_error(
  format('insert into public.household_members (household_id, user_id, status) values (%L, %L, ''active'')',
    (select v from ctx where k = 'household_a'), '55555555-5555-5555-5555-555555555555'),
  'F8 invite redemption cannot be bypassed with a direct membership write');
select test.expect_error(
  'update public.audit_events set action = ''created'' where id = 1',
  'F9 audit events cannot be updated by ordinary roles');
select test.expect_error(
  'insert into public.audit_events (household_id, actor_user_id, entity_type, entity_id, action) values (''00000000-0000-0000-0000-000000000000'', ''55555555-5555-5555-5555-555555555555'', ''expense'', ''00000000-0000-0000-0000-000000000000'', ''created'')',
  'F10 audit events cannot be inserted by ordinary roles');

-- Aarav (member of A) sees A, not B.
select test.set_user('11111111-1111-1111-1111-111111111111');
select test.assert(
  (select count(*) from public.expenses
    where household_id = (select v from ctx where k = 'household_a')) > 0,
  'F11 member can read their own household expenses');
select test.assert(
  (select count(*) from public.categories
    where household_id = (select v from ctx where k = 'household_b')) = 0,
  'F12 member cannot read another household''s categories');
select test.assert(
  (select count(*) from storage.objects where bucket_id = 'receipts') = 1,
  'F13 member can read their own household receipt object');
insert into public.categories (household_id, name, sort_order, created_by)
values ((select v from ctx where k = 'household_a'), 'RlsTestCat', 98,
        '11111111-1111-1111-1111-111111111111');
select test.assert(
  (select count(*) from public.categories
    where household_id = (select v from ctx where k = 'household_a')
      and name = 'RlsTestCat') = 1,
  'F14 active member can directly create a category');
delete from public.categories
 where household_id = (select v from ctx where k = 'household_a') and name = 'RlsTestCat';
select test.expect_error(
  format('insert into public.categories (household_id, name, sort_order, created_by) values (%L, ''Nope'', 99, %L)',
    (select v from ctx where k = 'household_b'), '11111111-1111-1111-1111-111111111111'),
  'F15 active member cannot write categories in another household');
reset role;

-- ============================================================ G. Audit immutability & allocation parity
-- Even the superuser cannot mutate audit rows (trigger, not just grants).
select test.expect_error(
  'update public.audit_events set action = ''created'' where id = 1',
  'G1 audit UPDATE is rejected by the immutability trigger');
select test.expect_error(
  'delete from public.audit_events where id = 1',
  'G2 audit DELETE is rejected by the immutability trigger');
select test.assert(
  (select actor_user_id from public.audit_events
    where entity_id = (select v from ctx where k = 'expense_e1')
      and action = 'created') = '11111111-1111-1111-1111-111111111111',
  'G3 audit events record the acting user');
select test.assert(
  (select count(*) from public.audit_events
    where household_id = (select v from ctx where k = 'household_a')) > 20,
  'G4 household A has a full audit trail');

-- SQL allocation == TypeScript allocation on every shared fixture
-- (tests/fixtures/financial-cases.json).
select test.assert_allocation(10000, 'equal_all', test.parts_eq3(),
  array[3334::bigint, 3333::bigint, 3333::bigint], 'G5 equal-100-among-3');
select test.assert_allocation(85000, 'equal_all', test.parts_eq3(),
  array[28334::bigint, 28333::bigint, 28333::bigint], 'G6 equal-850-among-3');
select test.assert_allocation(185000, 'equal_selected', test.parts_eq3(),
  array[61667::bigint, 61667::bigint, 61666::bigint], 'G7 equal-1850-among-3');
select test.assert_allocation(1, 'equal_all',
  jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx where k = 'member_aarav'), 'allocation_order', 0),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_meera'), 'allocation_order', 1)),
  array[1::bigint, 0::bigint], 'G8 equal-1-paise-among-2');
select test.assert_allocation(100000000, 'equal_all', test.parts_eq3(),
  array[33333334::bigint, 33333333::bigint, 33333333::bigint], 'G9 equal-max-among-3');
select test.assert_allocation(10000, 'percentages', test.parts_bp3(5000, 3000, 2000),
  array[5000::bigint, 3000::bigint, 2000::bigint], 'G10 percent-50-30-20');
select test.assert_allocation(10000, 'percentages', test.parts_bp3(3333, 3333, 3334),
  array[3333::bigint, 3333::bigint, 3334::bigint], 'G11 percent-thirds-exact');
select test.assert_allocation(100, 'percentages', test.parts_bp3(3333, 3333, 3334),
  array[33::bigint, 33::bigint, 34::bigint], 'G12 percent-fractional-paise');
select test.assert_allocation(101, 'percentages',
  jsonb_build_array(
    jsonb_build_object('member_id', (select v from ctx where k = 'member_aarav'), 'allocation_order', 0, 'input_value', 5000),
    jsonb_build_object('member_id', (select v from ctx where k = 'member_meera'), 'allocation_order', 1, 'input_value', 5000)),
  array[51::bigint, 50::bigint], 'G13 percent-tie-breaks-by-order');
select test.assert_allocation(85000, 'custom_amounts', test.parts_custom3(30000, 30000, 25000),
  array[30000::bigint, 30000::bigint, 25000::bigint], 'G14 custom-exact');
select test.assert_allocation(90000, 'custom_amounts', test.parts_custom_mr(45000, 45000),
  array[45000::bigint, 45000::bigint], 'G15 custom-payer-excluded');
select test.expect_error(
  'select * from public.allocate_shares(10000, ''percentages'', ''[{"member_id": "11111111-1111-1111-1111-111111111111", "allocation_order": 0, "input_value": 3333}, {"member_id": "22222222-2222-2222-2222-222222222222", "allocation_order": 1, "input_value": 3333}, {"member_id": "33333333-3333-3333-3333-333333333333", "allocation_order": 2, "input_value": 3333}]''::jsonb)',
  'G16 percentages totalling 9999 basis points are rejected');
select test.expect_error(
  'select * from public.allocate_shares(85000, ''custom_amounts'', ''[{"member_id": "11111111-1111-1111-1111-111111111111", "allocation_order": 0, "input_value": 30000}, {"member_id": "22222222-2222-2222-2222-222222222222", "allocation_order": 1, "input_value": 30000}]''::jsonb)',
  'G17 custom shares not totalling the amount are rejected');
select test.expect_error(
  'select * from public.allocate_shares(10000, ''equal_all'', ''[{"member_id": "11111111-1111-1111-1111-111111111111", "allocation_order": 0}, {"member_id": "11111111-1111-1111-1111-111111111111", "allocation_order": 1}]''::jsonb)',
  'G18 duplicate participants are rejected');
select test.expect_error(
  'select * from public.allocate_shares(10000, ''equal_all'', ''[]''::jsonb)',
  'G19 zero participants are rejected');
select test.expect_error(
  'select * from public.allocate_shares(0, ''equal_all'', ''[{"member_id": "11111111-1111-1111-1111-111111111111", "allocation_order": 0}]''::jsonb)',
  'G20 zero amount is rejected');
select test.expect_error(
  'select * from public.allocate_shares(100000001, ''equal_all'', ''[{"member_id": "11111111-1111-1111-1111-111111111111", "allocation_order": 0}]''::jsonb)',
  'G21 amount above ₹10,00,000 is rejected');

do $$ begin
  raise notice 'ALL PHASE 3 DATABASE TESTS PASSED';
end $$;
