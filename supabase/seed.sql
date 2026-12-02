-- Synthetic seed data for local development ONLY (Phase 3).
-- Never production household data. Run after migrations against a
-- local database:  psql -d <db> -f supabase/seed.sql
-- Creates the demo household "Flat 4B" (Aarav, Meera, Rohan) with two
-- demo expenses whose shares are computed by the server-side
-- allocate_shares function — balances are derived, never hardcoded.
-- Requires the auth shim (supabase/tests/setup_auth_shim.sql) when run
-- against bare Postgres.
--
-- NOTE: seed users have no passwords and cannot sign in; they exist so
-- foreign keys resolve. Real sign-in testing happens in Phase 4.

insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'aarav@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'meera@example.test'),
  ('33333333-3333-3333-3333-333333333333', 'rohan@example.test')
on conflict (id) do nothing;

insert into public.profiles (id, display_name) values
  ('11111111-1111-1111-1111-111111111111', 'Aarav Sharma'),
  ('22222222-2222-2222-2222-222222222222', 'Meera Patel'),
  ('33333333-3333-3333-3333-333333333333', 'Rohan')
on conflict (id) do nothing;

select set_config('app.current_user_id', '11111111-1111-1111-1111-111111111111', false);
create temp table seed_ctx (household_id uuid, invite_code text);
insert into seed_ctx select * from public.create_household('Flat 4B');

select set_config('app.current_user_id', '22222222-2222-2222-2222-222222222222', false);
select public.join_household((select invite_code from seed_ctx));

select set_config('app.current_user_id', '33333333-3333-3333-3333-333333333333', false);
select public.join_household((select invite_code from seed_ctx));

-- Demo expenses (as Aarav): ₹900 groceries split equally 3 ways,
-- ₹1,199 Wi-Fi paid by Meera split equally 3 ways.
select set_config('app.current_user_id', '11111111-1111-1111-1111-111111111111', false);
select public.create_expense(
  (select household_id from seed_ctx),
  'Weekly groceries', 'Nature''s Basket', 90000, public.today_ist(),
  (select id from public.household_members
    where household_id = (select household_id from seed_ctx)
      and user_id = '11111111-1111-1111-1111-111111111111'),
  (select id from public.categories
    where household_id = (select household_id from seed_ctx) and name = 'Groceries'),
  'equal_all',
  (select jsonb_agg(jsonb_build_object('member_id', id, 'allocation_order', rn))
   from (select id, row_number() over (order by created_at) - 1 as rn
         from public.household_members
         where household_id = (select household_id from seed_ctx) and status = 'active') s));

select set_config('app.current_user_id', '22222222-2222-2222-2222-222222222222', false);
select public.create_expense(
  (select household_id from seed_ctx),
  'Wi-Fi & Fiber', 'ACT Fibernet', 119900, public.today_ist(),
  (select id from public.household_members
    where household_id = (select household_id from seed_ctx)
      and user_id = '22222222-2222-2222-2222-222222222222'),
  (select id from public.categories
    where household_id = (select household_id from seed_ctx) and name = 'Utilities'),
  'equal_all',
  (select jsonb_agg(jsonb_build_object('member_id', id, 'allocation_order', rn))
   from (select id, row_number() over (order by created_at) - 1 as rn
         from public.household_members
         where household_id = (select household_id from seed_ctx) and status = 'active') s));

select 'Seed complete: Flat 4B with 3 members and 2 demo expenses.' as result;
