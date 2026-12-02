-- Phase 3 — 0009: transactional SQL functions (DATA_MODEL §9, ARCHITECTURE §8.1).
--
-- Every function derives the actor from auth.uid(), validates household
-- membership and cross-household references, recomputes shares, and
-- writes its audit event in the SAME transaction as the change.
-- All are SECURITY DEFINER so they can write audit events and bypass
-- RLS (clients have no direct write access to financial tables).

-- Internal audit writer (not for direct client use).
create or replace function public.audit_insert(
  p_household_id uuid,
  p_entity_type text,
  p_entity_id uuid,
  p_action text,
  p_before jsonb default null,
  p_after jsonb default null
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.audit_events
    (household_id, actor_user_id, entity_type, entity_id, action, before_data, after_data)
  values (p_household_id, auth.uid(), p_entity_type, p_entity_id, p_action, p_before, p_after);
$$;

-- Raises unless the caller is an ACTIVE member; returns their member id.
create or replace function public.require_active_member(p_household_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated.' using errcode = 'P0001';
  end if;
  select hm.id into v_member_id
  from public.household_members hm
  where hm.household_id = p_household_id
    and hm.user_id = auth.uid()
    and hm.status = 'active';
  if v_member_id is null then
    raise exception 'You are not an active member of this household.' using errcode = 'P0001';
  end if;
  return v_member_id;
end;
$$;

-- Raises unless the member belongs to the household and was eligible
-- (joined, not yet left) on the given date (DATA_MODEL §2.3, §4.8).
create or replace function public.assert_member_eligible(
  p_household_id uuid,
  p_member_id uuid,
  p_on_date date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_joined date;
  v_left date;
begin
  select (hm.joined_at at time zone 'Asia/Kolkata')::date,
         (hm.left_at at time zone 'Asia/Kolkata')::date
    into v_joined, v_left
    from public.household_members hm
    where hm.id = p_member_id and hm.household_id = p_household_id;
  if not found then
    raise exception 'Member % does not belong to this household.', p_member_id
      using errcode = 'P0001';
  end if;
  if v_joined > p_on_date then
    raise exception 'Member % joined after %.', p_member_id, p_on_date using errcode = 'P0001';
  end if;
  if v_left is not null and v_left < p_on_date then
    raise exception 'Member % left before %.', p_member_id, p_on_date using errcode = 'P0001';
  end if;
end;
$$;

-- Validates the participants JSONB array and that every listed member
-- is eligible on the expense date. Returns the member ids.
create or replace function public.assert_participants_eligible(
  p_household_id uuid,
  p_participants jsonb,
  p_on_date date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  elem jsonb;
begin
  for elem in select * from jsonb_array_elements(p_participants) loop
    perform public.assert_member_eligible(
      p_household_id, (elem ->> 'member_id')::uuid, p_on_date);
  end loop;
end;
$$;

-- ---- Households -------------------------------------------------------

-- Creates the household, the creator's membership, default categories
-- and a first invite code (raw code returned once, hash stored).
create or replace function public.create_household(p_name text)
returns table (out_household_id uuid, out_invite_code text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_household_id uuid;
  v_code text;
  v_attempts integer := 0;
  v_profile_exists boolean;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated.' using errcode = 'P0001';
  end if;
  if char_length(btrim(p_name)) < 1 or char_length(btrim(p_name)) > 60 then
    raise exception 'Household name must be 1–60 characters.' using errcode = 'P0001';
  end if;
  select exists (select 1 from public.profiles p where p.id = auth.uid()) into v_profile_exists;
  if not v_profile_exists then
    raise exception 'Profile not found. Complete signup first.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.household_members hm
             where hm.user_id = auth.uid() and hm.status = 'active') then
    raise exception 'You already have an active household.' using errcode = 'P0001';
  end if;

  insert into public.households (name, created_by)
  values (btrim(p_name), auth.uid())
  returning id into v_household_id;

  insert into public.household_members (household_id, user_id, status)
  values (v_household_id, auth.uid(), 'active');

  insert into public.categories (household_id, name, icon, color, sort_order, created_by)
  values
    (v_household_id, 'Groceries', 'shopping_cart', '#1A7F54', 1, auth.uid()),
    (v_household_id, 'Rent', 'home', '#4B47C9', 2, auth.uid()),
    (v_household_id, 'Utilities', 'bolt', '#8F5A00', 3, auth.uid()),
    (v_household_id, 'Eating out', 'restaurant', '#B93A26', 4, auth.uid()),
    (v_household_id, 'Travel', 'flight', '#6B5CE7', 5, auth.uid()),
    (v_household_id, 'Other', 'category', '#64748B', 6, auth.uid());

  loop
    v_attempts := v_attempts + 1;
    v_code := public.generate_invite_code();
    begin
      insert into public.household_invites
        (household_id, code_hash, created_by, expires_at)
      values (v_household_id, public.hash_invite_code(v_code), auth.uid(), now() + interval '7 days');
      exit;
    exception when unique_violation then
      if v_attempts >= 10 then raise; end if;
    end;
  end loop;

  perform public.audit_insert(
    v_household_id, 'household', v_household_id, 'created',
    null, jsonb_build_object('name', btrim(p_name)));

  out_household_id := v_household_id;
  out_invite_code := v_code;
  return next;
end;
$$;

-- Joins via invite code. One generic error for every failure mode
-- (unknown / expired / revoked / full / already in a household) — PRD E11.
create or replace function public.join_household(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_invite record;
  v_household_id uuid;
  v_member_id uuid;
  v_active_count integer;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated.' using errcode = 'P0001';
  end if;
  select i.* into v_invite
  from public.household_invites i
  where i.code_hash = public.hash_invite_code(upper(regexp_replace(p_code, '\s', '', 'g')))
    and i.revoked_at is null
    and (i.expires_at is null or i.expires_at > now())
    and (i.max_uses is null or i.use_count < i.max_uses)
  limit 1;
  if not found then
    raise exception 'That code didn''t work.' using errcode = 'P0001';
  end if;
  v_household_id := v_invite.household_id;

  select count(*) into v_active_count
  from public.household_members hm
  where hm.household_id = v_household_id and hm.status = 'active';
  if v_active_count >= public.household_capacity() then
    raise exception 'That code didn''t work.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.household_members hm
             where hm.user_id = auth.uid() and hm.status = 'active') then
    raise exception 'That code didn''t work.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profiles p where p.id = auth.uid()) then
    raise exception 'Profile not found. Complete signup first.' using errcode = 'P0001';
  end if;

  insert into public.household_members (household_id, user_id, status)
  values (v_household_id, auth.uid(), 'active')
  returning id into v_member_id;

  update public.household_invites
  set use_count = use_count + 1
  where id = v_invite.id;

  perform public.audit_insert(
    v_household_id, 'household_member', v_member_id, 'joined',
    null, jsonb_build_object('user_id', auth.uid()));

  return v_household_id;
end;
$$;

-- Revokes the current code and issues a replacement (raw code once).
create or replace function public.regenerate_invite(p_household_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text;
  v_attempts integer := 0;
  v_invite_id uuid;
begin
  perform public.require_active_member(p_household_id);

  update public.household_invites
  set revoked_at = now()
  where household_id = p_household_id and revoked_at is null;

  loop
    v_attempts := v_attempts + 1;
    v_code := public.generate_invite_code();
    begin
      insert into public.household_invites
        (household_id, code_hash, created_by, expires_at)
      values (p_household_id, public.hash_invite_code(v_code), auth.uid(), now() + interval '7 days')
      returning id into v_invite_id;
      exit;
    exception when unique_violation then
      if v_attempts >= 10 then raise; end if;
    end;
  end loop;

  perform public.audit_insert(
    p_household_id, 'household_invite', v_invite_id, 'invite_regenerated',
    null, jsonb_build_object('revoked_previous', true));

  return v_code;
end;
$$;

-- Marks the caller inactive from the effective date. History and
-- outstanding balances are preserved (PRD E12, DATA_MODEL §12).
create or replace function public.leave_household(
  p_household_id uuid,
  p_effective_date date default public.today_ist()
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member_id uuid;
begin
  v_member_id := public.require_active_member(p_household_id);
  if p_effective_date > public.today_ist() then
    raise exception 'Leave date cannot be in the future.' using errcode = 'P0001';
  end if;

  update public.household_members
  set status = 'inactive',
      left_at = (p_effective_date::timestamp at time zone 'Asia/Kolkata')
  where id = v_member_id;

  perform public.audit_insert(
    p_household_id, 'household_member', v_member_id, 'left',
    jsonb_build_object('status', 'active'),
    jsonb_build_object('status', 'inactive', 'left_at', p_effective_date));
end;
$$;

-- ---- Expenses ---------------------------------------------------------

create or replace function public.create_expense(
  p_household_id uuid,
  p_description text,
  p_merchant_name text,
  p_amount_paise bigint,
  p_expense_date date,
  p_paid_by_member_id uuid,
  p_category_id uuid,
  p_split_method text,
  p_participants jsonb,
  p_split_input jsonb default null,
  p_participant_group_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_expense_id uuid;
  v_expense_date date := coalesce(p_expense_date, public.today_ist());
  v_share_total bigint;
  v_shares jsonb;
begin
  perform public.require_active_member(p_household_id);
  if char_length(btrim(p_description)) < 1 or char_length(btrim(p_description)) > 120 then
    raise exception 'Description must be 1–120 characters.' using errcode = 'P0001';
  end if;
  if p_merchant_name is not null and char_length(p_merchant_name) > 120 then
    raise exception 'Merchant name must be at most 120 characters.' using errcode = 'P0001';
  end if;
  if v_expense_date > public.today_ist() then
    raise exception 'Expense date cannot be in the future.' using errcode = 'P0001';
  end if;
  perform public.assert_member_eligible(p_household_id, p_paid_by_member_id, v_expense_date);
  if not exists (select 1 from public.categories c
                 where c.id = p_category_id and c.household_id = p_household_id
                   and c.archived_at is null) then
    raise exception 'Category does not belong to this household or is archived.'
      using errcode = 'P0001';
  end if;
  if p_participant_group_id is not null
     and not exists (select 1 from public.participant_groups g
                     where g.id = p_participant_group_id and g.household_id = p_household_id) then
    raise exception 'Participant group does not belong to this household.'
      using errcode = 'P0001';
  end if;
  perform public.assert_participants_eligible(p_household_id, p_participants, v_expense_date);

  insert into public.expenses
    (household_id, description, merchant_name, amount_paise, expense_date,
     paid_by_member_id, category_id, split_method, split_input,
     participant_group_id, created_by, updated_by)
  values
    (p_household_id, btrim(p_description), nullif(btrim(p_merchant_name), ''),
     p_amount_paise, v_expense_date, p_paid_by_member_id, p_category_id,
     p_split_method, p_split_input, p_participant_group_id, auth.uid(), auth.uid())
  returning id into v_expense_id;

  -- Server recomputes shares; client-supplied shares are never trusted.
  insert into public.expense_shares
    (expense_id, household_id, household_member_id, share_paise, allocation_order,
     input_basis_points)
  select v_expense_id, p_household_id, a.member_id, a.share_paise, a.allocation_order,
         case when p_split_method = 'percentages'
              then (elem ->> 'input_value')::integer end
  from public.allocate_shares(p_amount_paise, p_split_method, p_participants) a
  join jsonb_array_elements(p_participants) elem
    on (elem ->> 'member_id')::uuid = a.member_id;

  select coalesce(sum(share_paise), 0) into v_share_total
  from public.expense_shares where expense_id = v_expense_id;
  if v_share_total <> p_amount_paise then
    raise exception 'Share total % does not equal expense amount %.', v_share_total, p_amount_paise
      using errcode = 'P0001';
  end if;

  select jsonb_agg(jsonb_build_object(
           'member_id', household_member_id, 'share_paise', share_paise,
           'allocation_order', allocation_order) order by allocation_order)
    into v_shares
    from public.expense_shares where expense_id = v_expense_id;

  perform public.audit_insert(
    p_household_id, 'expense', v_expense_id, 'created', null,
    jsonb_build_object(
      'description', btrim(p_description), 'amount_paise', p_amount_paise,
      'expense_date', v_expense_date, 'paid_by_member_id', p_paid_by_member_id,
      'split_method', p_split_method, 'shares', v_shares));

  return v_expense_id;
end;
$$;

create or replace function public.update_expense(
  p_expense_id uuid,
  p_expected_version integer,
  p_description text,
  p_merchant_name text,
  p_amount_paise bigint,
  p_expense_date date,
  p_paid_by_member_id uuid,
  p_category_id uuid,
  p_split_method text,
  p_participants jsonb,
  p_split_input jsonb default null,
  p_participant_group_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exp public.expenses%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_share_total bigint;
  v_shares jsonb;
begin
  select * into v_exp from public.expenses e where e.id = p_expense_id for update;
  if not found then
    raise exception 'Expense not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_exp.household_id);
  if v_exp.deleted_at is not null then
    raise exception 'Cannot edit a deleted expense. Restore it first.' using errcode = 'P0001';
  end if;
  if v_exp.version <> p_expected_version then
    raise exception 'Version conflict: expense was modified by another member (current version %). Reload before saving.', v_exp.version
      using errcode = 'P0001';
  end if;
  if char_length(btrim(p_description)) < 1 or char_length(btrim(p_description)) > 120 then
    raise exception 'Description must be 1–120 characters.' using errcode = 'P0001';
  end if;
  if p_expense_date > public.today_ist() then
    raise exception 'Expense date cannot be in the future.' using errcode = 'P0001';
  end if;
  perform public.assert_member_eligible(v_exp.household_id, p_paid_by_member_id, p_expense_date);
  if not exists (select 1 from public.categories c
                 where c.id = p_category_id and c.household_id = v_exp.household_id
                   and c.archived_at is null) then
    raise exception 'Category does not belong to this household or is archived.'
      using errcode = 'P0001';
  end if;
  perform public.assert_participants_eligible(v_exp.household_id, p_participants, p_expense_date);

  select jsonb_build_object(
           'description', v_exp.description, 'amount_paise', v_exp.amount_paise,
           'expense_date', v_exp.expense_date, 'paid_by_member_id', v_exp.paid_by_member_id,
           'split_method', v_exp.split_method,
           'shares', (select jsonb_agg(jsonb_build_object(
                        'member_id', s.household_member_id, 'share_paise', s.share_paise,
                        'allocation_order', s.allocation_order) order by s.allocation_order)
                      from public.expense_shares s where s.expense_id = p_expense_id))
    into v_before;

  update public.expenses
  set description = btrim(p_description),
      merchant_name = nullif(btrim(p_merchant_name), ''),
      amount_paise = p_amount_paise,
      expense_date = p_expense_date,
      paid_by_member_id = p_paid_by_member_id,
      category_id = p_category_id,
      split_method = p_split_method,
      split_input = p_split_input,
      participant_group_id = p_participant_group_id,
      updated_by = auth.uid(),
      version = version + 1
  where id = p_expense_id;

  delete from public.expense_shares where expense_id = p_expense_id;
  insert into public.expense_shares
    (expense_id, household_id, household_member_id, share_paise, allocation_order,
     input_basis_points)
  select p_expense_id, v_exp.household_id, a.member_id, a.share_paise, a.allocation_order,
         case when p_split_method = 'percentages'
              then (elem ->> 'input_value')::integer end
  from public.allocate_shares(p_amount_paise, p_split_method, p_participants) a
  join jsonb_array_elements(p_participants) elem
    on (elem ->> 'member_id')::uuid = a.member_id;

  select coalesce(sum(share_paise), 0) into v_share_total
  from public.expense_shares where expense_id = p_expense_id;
  if v_share_total <> p_amount_paise then
    raise exception 'Share total % does not equal expense amount %.', v_share_total, p_amount_paise
      using errcode = 'P0001';
  end if;

  select jsonb_build_object(
           'description', btrim(p_description), 'amount_paise', p_amount_paise,
           'expense_date', p_expense_date, 'paid_by_member_id', p_paid_by_member_id,
           'split_method', p_split_method,
           'shares', (select jsonb_agg(jsonb_build_object(
                        'member_id', s.household_member_id, 'share_paise', s.share_paise,
                        'allocation_order', s.allocation_order) order by s.allocation_order)
                      from public.expense_shares s where s.expense_id = p_expense_id))
    into v_after;

  perform public.audit_insert(
    v_exp.household_id, 'expense', p_expense_id, 'updated', v_before, v_after);
end;
$$;

create or replace function public.soft_delete_expense(p_expense_id uuid, p_expected_version integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exp public.expenses%rowtype;
begin
  select * into v_exp from public.expenses e where e.id = p_expense_id for update;
  if not found then
    raise exception 'Expense not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_exp.household_id);
  if v_exp.deleted_at is not null then
    raise exception 'Expense is already deleted.' using errcode = 'P0001';
  end if;
  if v_exp.version <> p_expected_version then
    raise exception 'Version conflict: expense was modified by another member (current version %). Reload before saving.', v_exp.version
      using errcode = 'P0001';
  end if;

  update public.expenses
  set deleted_at = now(), deleted_by = auth.uid(), version = version + 1
  where id = p_expense_id;

  perform public.audit_insert(
    v_exp.household_id, 'expense', p_expense_id, 'deleted',
    jsonb_build_object('amount_paise', v_exp.amount_paise, 'description', v_exp.description),
    jsonb_build_object('deleted_at', now()));
end;
$$;

create or replace function public.restore_expense(p_expense_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exp public.expenses%rowtype;
begin
  select * into v_exp from public.expenses e where e.id = p_expense_id for update;
  if not found then
    raise exception 'Expense not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_exp.household_id);
  if v_exp.deleted_at is null then
    raise exception 'Expense is not deleted.' using errcode = 'P0001';
  end if;

  update public.expenses
  set deleted_at = null, deleted_by = null, version = version + 1
  where id = p_expense_id;

  perform public.audit_insert(
    v_exp.household_id, 'expense', p_expense_id, 'restored',
    jsonb_build_object('deleted_at', v_exp.deleted_at),
    jsonb_build_object('deleted_at', null));
end;
$$;

-- ---- Settlements ------------------------------------------------------

create or replace function public.create_settlement(
  p_household_id uuid,
  p_payer_member_id uuid,
  p_payee_member_id uuid,
  p_amount_paise bigint,
  p_settlement_date date,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settlement_id uuid;
  v_date date := coalesce(p_settlement_date, public.today_ist());
begin
  perform public.require_active_member(p_household_id);
  if p_payer_member_id = p_payee_member_id then
    raise exception 'Settlement payer and payee must be different members.'
      using errcode = 'P0001';
  end if;
  if p_amount_paise is null or p_amount_paise < 1 or p_amount_paise > 100000000 then
    raise exception 'Settlement amount must be between 1 and 100,000,000 paise.'
      using errcode = 'P0001';
  end if;
  if v_date > public.today_ist() then
    raise exception 'Settlement date cannot be in the future.' using errcode = 'P0001';
  end if;
  if p_note is not null and char_length(p_note) > 200 then
    raise exception 'Settlement note must be at most 200 characters.' using errcode = 'P0001';
  end if;
  -- Both counterparties must belong to the household; inactive members
  -- may still settle historical balances (DATA_MODEL §4.12).
  if not exists (select 1 from public.household_members hm
                 where hm.id = p_payer_member_id and hm.household_id = p_household_id) then
    raise exception 'Payer does not belong to this household.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.household_members hm
                 where hm.id = p_payee_member_id and hm.household_id = p_household_id) then
    raise exception 'Payee does not belong to this household.' using errcode = 'P0001';
  end if;

  insert into public.settlements
    (household_id, payer_member_id, payee_member_id, amount_paise, settlement_date, note, created_by)
  values (p_household_id, p_payer_member_id, p_payee_member_id, p_amount_paise, v_date, p_note, auth.uid())
  returning id into v_settlement_id;

  perform public.audit_insert(
    p_household_id, 'settlement', v_settlement_id, 'created', null,
    jsonb_build_object(
      'payer_member_id', p_payer_member_id, 'payee_member_id', p_payee_member_id,
      'amount_paise', p_amount_paise, 'settlement_date', v_date, 'note', p_note));

  return v_settlement_id;
end;
$$;

create or replace function public.update_settlement(
  p_settlement_id uuid,
  p_expected_version integer,
  p_payer_member_id uuid,
  p_payee_member_id uuid,
  p_amount_paise bigint,
  p_settlement_date date,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_set public.settlements%rowtype;
  v_before jsonb;
begin
  select * into v_set from public.settlements s where s.id = p_settlement_id for update;
  if not found then
    raise exception 'Settlement not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_set.household_id);
  if v_set.deleted_at is not null then
    raise exception 'Cannot edit a deleted settlement. Restore it first.' using errcode = 'P0001';
  end if;
  if v_set.version <> p_expected_version then
    raise exception 'Version conflict: settlement was modified by another member (current version %). Reload before saving.', v_set.version
      using errcode = 'P0001';
  end if;
  if p_payer_member_id = p_payee_member_id then
    raise exception 'Settlement payer and payee must be different members.'
      using errcode = 'P0001';
  end if;
  if p_amount_paise is null or p_amount_paise < 1 or p_amount_paise > 100000000 then
    raise exception 'Settlement amount must be between 1 and 100,000,000 paise.'
      using errcode = 'P0001';
  end if;
  if p_settlement_date > public.today_ist() then
    raise exception 'Settlement date cannot be in the future.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.household_members hm
                 where hm.id = p_payer_member_id and hm.household_id = v_set.household_id)
     or not exists (select 1 from public.household_members hm
                 where hm.id = p_payee_member_id and hm.household_id = v_set.household_id) then
    raise exception 'Settlement counterparties must belong to this household.'
      using errcode = 'P0001';
  end if;

  v_before := jsonb_build_object(
    'payer_member_id', v_set.payer_member_id, 'payee_member_id', v_set.payee_member_id,
    'amount_paise', v_set.amount_paise, 'settlement_date', v_set.settlement_date,
    'note', v_set.note);

  update public.settlements
  set payer_member_id = p_payer_member_id,
      payee_member_id = p_payee_member_id,
      amount_paise = p_amount_paise,
      settlement_date = p_settlement_date,
      note = p_note,
      version = version + 1
  where id = p_settlement_id;

  perform public.audit_insert(
    v_set.household_id, 'settlement', p_settlement_id, 'updated', v_before,
    jsonb_build_object(
      'payer_member_id', p_payer_member_id, 'payee_member_id', p_payee_member_id,
      'amount_paise', p_amount_paise, 'settlement_date', p_settlement_date, 'note', p_note));
end;
$$;

create or replace function public.soft_delete_settlement(p_settlement_id uuid, p_expected_version integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_set public.settlements%rowtype;
begin
  select * into v_set from public.settlements s where s.id = p_settlement_id for update;
  if not found then
    raise exception 'Settlement not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_set.household_id);
  if v_set.deleted_at is not null then
    raise exception 'Settlement is already deleted.' using errcode = 'P0001';
  end if;
  if v_set.version <> p_expected_version then
    raise exception 'Version conflict: settlement was modified by another member (current version %). Reload before saving.', v_set.version
      using errcode = 'P0001';
  end if;

  update public.settlements
  set deleted_at = now(), deleted_by = auth.uid(), version = version + 1
  where id = p_settlement_id;

  perform public.audit_insert(
    v_set.household_id, 'settlement', p_settlement_id, 'deleted',
    jsonb_build_object('amount_paise', v_set.amount_paise),
    jsonb_build_object('deleted_at', now()));
end;
$$;

create or replace function public.restore_settlement(p_settlement_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_set public.settlements%rowtype;
begin
  select * into v_set from public.settlements s where s.id = p_settlement_id for update;
  if not found then
    raise exception 'Settlement not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_set.household_id);
  if v_set.deleted_at is null then
    raise exception 'Settlement is not deleted.' using errcode = 'P0001';
  end if;

  update public.settlements
  set deleted_at = null, deleted_by = null, version = version + 1
  where id = p_settlement_id;

  perform public.audit_insert(
    v_set.household_id, 'settlement', p_settlement_id, 'restored',
    jsonb_build_object('deleted_at', v_set.deleted_at),
    jsonb_build_object('deleted_at', null));
end;
$$;

-- ---- Recurring bills --------------------------------------------------

-- Idempotently generates this month's draft instances for every active
-- template (unique (template_id, billing_month) + existence check).
-- Returns the number of drafts created by this call.
create or replace function public.generate_recurring_drafts(
  p_household_id uuid,
  p_billing_month date
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_month date := date_trunc('month', p_billing_month)::date;
  v_created integer := 0;
  tmpl record;
  v_instance_id uuid;
begin
  perform public.require_active_member(p_household_id);

  for tmpl in
    select * from public.recurring_bill_templates t
    where t.household_id = p_household_id
      and t.active and t.archived_at is null
  loop
    if not exists (select 1 from public.recurring_bill_instances i
                   where i.template_id = tmpl.id and i.billing_month = v_month) then
      insert into public.recurring_bill_instances
        (household_id, template_id, billing_month,
         due_date, status, amount_paise, split_method, split_input)
      values
        (p_household_id, tmpl.id, v_month,
         v_month + (tmpl.due_day - 1),
         'draft', tmpl.amount_paise, tmpl.split_method, tmpl.split_input)
      returning id into v_instance_id;

      insert into public.recurring_bill_instance_members
        (instance_id, household_id, household_member_id, allocation_order, input_value)
      select v_instance_id, p_household_id, m.household_member_id, m.allocation_order, m.input_value
      from public.recurring_bill_template_members m
      where m.template_id = tmpl.id;

      v_created := v_created + 1;
    end if;
  end loop;

  return v_created;
end;
$$;

-- Confirms a draft: row lock + status check make double confirmation
-- fail safely with 'Already confirmed' and create exactly one expense.
create or replace function public.confirm_recurring_instance(
  p_instance_id uuid,
  p_payer_member_id uuid,
  p_amount_paise bigint default null,
  p_expense_date date default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inst public.recurring_bill_instances%rowtype;
  v_tmpl public.recurring_bill_templates%rowtype;
  v_amount bigint;
  v_date date;
  v_participants jsonb;
  v_expense_id uuid;
  v_share_total bigint;
  v_shares jsonb;
  v_moved_out text;
begin
  select * into v_inst
  from public.recurring_bill_instances i where i.id = p_instance_id for update;
  if not found then
    raise exception 'Recurring bill instance not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_inst.household_id);
  if v_inst.status = 'confirmed' then
    raise exception 'Already confirmed.' using errcode = 'P0001';
  end if;
  if v_inst.status = 'skipped' then
    raise exception 'Instance was skipped for this month. Restore it to draft before confirming.'
      using errcode = 'P0001';
  end if;

  select * into v_tmpl
  from public.recurring_bill_templates t where t.id = v_inst.template_id;
  if not v_tmpl.active then
    raise exception 'Template is deactivated.' using errcode = 'P0001';
  end if;

  -- A participant who moved out must be reviewed, never silently dropped.
  select string_agg(p.display_name, ', ') into v_moved_out
  from public.recurring_bill_instance_members im
  join public.household_members hm on hm.id = im.household_member_id
  join public.profiles p on p.id = hm.user_id
  where im.instance_id = p_instance_id and hm.status = 'inactive';
  if v_moved_out is not null then
    raise exception 'Participant review needed: % moved out. Review participants before confirming.',
      v_moved_out using errcode = 'P0001';
  end if;

  v_amount := coalesce(p_amount_paise, v_inst.amount_paise);
  v_date := coalesce(p_expense_date, public.today_ist());
  if v_date > public.today_ist() then
    raise exception 'Expense date cannot be in the future.' using errcode = 'P0001';
  end if;
  perform public.assert_member_eligible(v_inst.household_id, p_payer_member_id, v_date);

  select jsonb_agg(jsonb_build_object(
           'member_id', household_member_id,
           'allocation_order', allocation_order,
           'input_value', input_value) order by allocation_order)
    into v_participants
    from public.recurring_bill_instance_members
    where instance_id = p_instance_id;
  if v_participants is null then
    raise exception 'Instance has no participants.' using errcode = 'P0001';
  end if;

  insert into public.expenses
    (household_id, description, amount_paise, expense_date,
     paid_by_member_id, category_id, split_method, split_input,
     created_by, updated_by)
  values
    (v_inst.household_id, v_tmpl.name, v_amount, v_date,
     p_payer_member_id, v_tmpl.category_id, v_inst.split_method, v_inst.split_input,
     auth.uid(), auth.uid())
  returning id into v_expense_id;

  insert into public.expense_shares
    (expense_id, household_id, household_member_id, share_paise, allocation_order,
     input_basis_points)
  select v_expense_id, v_inst.household_id, a.member_id, a.share_paise, a.allocation_order,
         case when v_inst.split_method = 'percentages'
              then (elem ->> 'input_value')::integer end
  from public.allocate_shares(v_amount, v_inst.split_method, v_participants) a
  join jsonb_array_elements(v_participants) elem
    on (elem ->> 'member_id')::uuid = a.member_id;

  select coalesce(sum(share_paise), 0) into v_share_total
  from public.expense_shares where expense_id = v_expense_id;
  if v_share_total <> v_amount then
    raise exception 'Share total % does not equal expense amount %.', v_share_total, v_amount
      using errcode = 'P0001';
  end if;

  update public.recurring_bill_instances
  set status = 'confirmed',
      created_expense_id = v_expense_id,
      confirmed_by = auth.uid(),
      confirmed_at = now()
  where id = p_instance_id;

  select jsonb_agg(jsonb_build_object(
           'member_id', household_member_id, 'share_paise', share_paise,
           'allocation_order', allocation_order) order by allocation_order)
    into v_shares
    from public.expense_shares where expense_id = v_expense_id;

  perform public.audit_insert(
    v_inst.household_id, 'expense', v_expense_id, 'created', null,
    jsonb_build_object(
      'description', v_tmpl.name, 'amount_paise', v_amount,
      'expense_date', v_date, 'paid_by_member_id', p_payer_member_id,
      'split_method', v_inst.split_method, 'shares', v_shares,
      'recurring_bill_instance_id', p_instance_id));
  perform public.audit_insert(
    v_inst.household_id, 'recurring_bill_instance', p_instance_id, 'confirmed',
    jsonb_build_object('status', 'draft'),
    jsonb_build_object('status', 'confirmed', 'created_expense_id', v_expense_id));

  return v_expense_id;
end;
$$;

create or replace function public.skip_recurring_instance(p_instance_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inst public.recurring_bill_instances%rowtype;
begin
  select * into v_inst
  from public.recurring_bill_instances i where i.id = p_instance_id for update;
  if not found then
    raise exception 'Recurring bill instance not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_inst.household_id);
  if v_inst.status <> 'draft' then
    raise exception 'Only a draft instance can be skipped (current status: %).', v_inst.status
      using errcode = 'P0001';
  end if;

  update public.recurring_bill_instances set status = 'skipped' where id = p_instance_id;
  perform public.audit_insert(
    v_inst.household_id, 'recurring_bill_instance', p_instance_id, 'skipped',
    jsonb_build_object('status', 'draft'),
    jsonb_build_object('status', 'skipped'));
end;
$$;

create or replace function public.restore_recurring_instance(p_instance_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inst public.recurring_bill_instances%rowtype;
begin
  select * into v_inst
  from public.recurring_bill_instances i where i.id = p_instance_id for update;
  if not found then
    raise exception 'Recurring bill instance not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_inst.household_id);
  if v_inst.status <> 'skipped' then
    raise exception 'Only a skipped instance can be restored to draft (current status: %).', v_inst.status
      using errcode = 'P0001';
  end if;

  update public.recurring_bill_instances set status = 'draft' where id = p_instance_id;
  perform public.audit_insert(
    v_inst.household_id, 'recurring_bill_instance', p_instance_id, 'restored',
    jsonb_build_object('status', 'skipped'),
    jsonb_build_object('status', 'draft'));
end;
$$;
