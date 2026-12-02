-- Phase 3 — 0008: split allocation, balances, settlement suggestions
-- (DATA_MODEL §5–§7). These MUST match src/domains/splits and
-- src/domains/balances exactly; tests/fixtures/financial-cases.json
-- is the shared contract (verified in tests/integration/phase3-allocation.test.ts).

-- Exact integer-paise allocation. Participants are a JSON array of
-- {member_id, allocation_order, input_value?}; input_value is paise
-- for custom_amounts and basis points for percentages.
create or replace function public.allocate_shares(
  p_amount_paise bigint,
  p_split_method text,
  p_participants jsonb
)
returns table (member_id uuid, share_paise bigint, allocation_order integer)
language plpgsql
stable
as $$
declare
  v_count integer;
  v_total_bp bigint;
  v_total_custom bigint;
  elem jsonb;
begin
  if p_amount_paise is null or p_amount_paise < 1 or p_amount_paise > 100000000 then
    raise exception 'Expense amount must be between 1 and 100,000,000 paise.'
      using errcode = 'P0001';
  end if;
  if p_split_method not in ('equal_all', 'equal_selected', 'custom_amounts', 'percentages') then
    raise exception 'Unknown split method: %', p_split_method using errcode = 'P0001';
  end if;
  if p_participants is null or jsonb_typeof(p_participants) <> 'array' then
    raise exception 'Participants must be a JSON array.' using errcode = 'P0001';
  end if;
  v_count := jsonb_array_length(p_participants);
  if v_count = 0 then
    raise exception 'An expense must have at least one participant.' using errcode = 'P0001';
  end if;

  -- Shape validation (mirrors the TypeScript validateParticipants).
  for elem in select * from jsonb_array_elements(p_participants) loop
    if elem ->> 'member_id' is null then
      raise exception 'Each participant must have a member_id.' using errcode = 'P0001';
    end if;
    perform (elem ->> 'member_id')::uuid;
    if elem ->> 'allocation_order' is null or (elem ->> 'allocation_order')::integer < 0 then
      raise exception 'allocation_order for % must be a non-negative integer.', elem ->> 'member_id'
        using errcode = 'P0001';
    end if;
    if p_split_method in ('custom_amounts', 'percentages') then
      if elem ->> 'input_value' is null or (elem ->> 'input_value')::bigint < 0 then
        raise exception 'input_value for % must be a non-negative integer.', elem ->> 'member_id'
          using errcode = 'P0001';
      end if;
    end if;
  end loop;
  if exists (
    select 1 from jsonb_array_elements(p_participants) e
    group by e ->> 'member_id' having count(*) > 1
  ) then
    raise exception 'Duplicate participant.' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_participants) e
    group by e ->> 'allocation_order' having count(*) > 1
  ) then
    raise exception 'Duplicate allocation_order.' using errcode = 'P0001';
  end if;

  if p_split_method in ('equal_all', 'equal_selected') then
    -- floor(A/N) each; one extra paise to the first A mod N by order.
    return query
    select (s.e ->> 'member_id')::uuid,
           (p_amount_paise / v_count) + case when s.rn <= (p_amount_paise % v_count) then 1 else 0 end,
           (s.e ->> 'allocation_order')::integer
    from (
      select e, row_number() over (order by (e ->> 'allocation_order')::integer) as rn
      from jsonb_array_elements(p_participants) e
    ) s
    order by 3;
    return;
  end if;

  if p_split_method = 'custom_amounts' then
    select coalesce(sum((e ->> 'input_value')::bigint), 0)
      into v_total_custom
      from jsonb_array_elements(p_participants) e;
    if v_total_custom <> p_amount_paise then
      raise exception 'Custom shares total % paise but the expense is % paise (% paise %). Custom shares are never auto-adjusted.',
        v_total_custom, p_amount_paise,
        abs(p_amount_paise - v_total_custom),
        case when p_amount_paise > v_total_custom then 'unassigned' else 'over' end
        using errcode = 'P0001';
    end if;
    return query
    select (e ->> 'member_id')::uuid,
           (e ->> 'input_value')::bigint,
           (e ->> 'allocation_order')::integer
    from jsonb_array_elements(p_participants) e
    order by 3;
    return;
  end if;

  -- percentages: largest-remainder method on integer basis points.
  select coalesce(sum((e ->> 'input_value')::bigint), 0)
    into v_total_bp
    from jsonb_array_elements(p_participants) e;
  if v_total_bp <> 10000 then
    raise exception 'Percentages must total 10,000 basis points (100%%), got %.', v_total_bp
      using errcode = 'P0001';
  end if;
  return query
  with floored as (
    select (e ->> 'member_id')::uuid as mid,
           (e ->> 'allocation_order')::integer as aord,
           (p_amount_paise * (e ->> 'input_value')::bigint) / 10000 as floor_share,
           (p_amount_paise * (e ->> 'input_value')::bigint) % 10000 as remainder
    from jsonb_array_elements(p_participants) e
  ), ranked as (
    select f.*,
           row_number() over (order by f.remainder desc, f.aord asc) as rn,
           (select p_amount_paise - sum(floor_share) from floored) as leftover
    from floored f
  )
  select mid, floor_share + case when rn <= leftover then 1 else 0 end, aord
  from ranked
  order by 3;
  return;
end;
$$;

-- Member net positions (DATA_MODEL §2.1, §6):
--   net = paid − shares + settlements_paid − settlements_received
-- Positive = household owes the member. Household total is exactly 0.
create or replace function public.household_balances(p_household_id uuid)
returns table (household_member_id uuid, net_position_paise bigint)
language sql
stable
security invoker
as $$
  select m.id,
         coalesce(paid.total, 0)
         - coalesce(deb.total, 0)
         + coalesce(sp.total, 0)
         - coalesce(sr.total, 0)
  from public.household_members m
  left join (
    select paid_by_member_id, sum(amount_paise) as total
    from public.expenses
    where household_id = p_household_id and deleted_at is null
    group by 1
  ) paid on paid.paid_by_member_id = m.id
  left join (
    select es.household_member_id, sum(es.share_paise) as total
    from public.expense_shares es
    join public.expenses e on e.id = es.expense_id
    where e.household_id = p_household_id and e.deleted_at is null
    group by 1
  ) deb on deb.household_member_id = m.id
  left join (
    select payer_member_id, sum(amount_paise) as total
    from public.settlements
    where household_id = p_household_id and deleted_at is null
    group by 1
  ) sp on sp.payer_member_id = m.id
  left join (
    select payee_member_id, sum(amount_paise) as total
    from public.settlements
    where household_id = p_household_id and deleted_at is null
    group by 1
  ) sr on sr.payee_member_id = m.id
  where m.household_id = p_household_id;
$$;

-- Read model for all households. security_invoker: the caller's RLS
-- policies on the underlying tables decide which rows are visible.
create or replace view public.member_balances
with (security_invoker = true) as
  select m.household_id,
         m.id as household_member_id,
         coalesce(paid.total, 0)
         - coalesce(deb.total, 0)
         + coalesce(sp.total, 0)
         - coalesce(sr.total, 0) as net_position_paise
  from public.household_members m
  left join (
    select paid_by_member_id, sum(amount_paise) as total
    from public.expenses where deleted_at is null group by 1
  ) paid on paid.paid_by_member_id = m.id
  left join (
    select es.household_member_id, sum(es.share_paise) as total
    from public.expense_shares es
    join public.expenses e on e.id = es.expense_id
    where e.deleted_at is null group by 1
  ) deb on deb.household_member_id = m.id
  left join (
    select payer_member_id, sum(amount_paise) as total
    from public.settlements where deleted_at is null group by 1
  ) sp on sp.payer_member_id = m.id
  left join (
    select payee_member_id, sum(amount_paise) as total
    from public.settlements where deleted_at is null group by 1
  ) sr on sr.payee_member_id = m.id;

-- Greedy settlement suggestions (DATA_MODEL §7.1). Suggestions are
-- NOT payments; recording a settlement is the only balance effect.
create or replace function public.settlement_suggestions(p_household_id uuid)
returns table (from_member_id uuid, to_member_id uuid, amount_paise bigint)
language plpgsql
stable
security invoker
as $$
declare
  debtor_ids uuid[] := '{}';
  debtor_amounts bigint[] := '{}';
  creditor_ids uuid[] := '{}';
  creditor_amounts bigint[] := '{}';
  v_amount bigint;
begin
  select array_agg(household_member_id order by abs(net_position_paise) desc, household_member_id asc),
         array_agg(-net_position_paise order by abs(net_position_paise) desc, household_member_id asc)
    into debtor_ids, debtor_amounts
    from public.household_balances(p_household_id)
    where net_position_paise < 0;
  select array_agg(household_member_id order by abs(net_position_paise) desc, household_member_id asc),
         array_agg(net_position_paise order by abs(net_position_paise) desc, household_member_id asc)
    into creditor_ids, creditor_amounts
    from public.household_balances(p_household_id)
    where net_position_paise > 0;

  debtor_ids := coalesce(debtor_ids, '{}');
  debtor_amounts := coalesce(debtor_amounts, '{}');
  creditor_ids := coalesce(creditor_ids, '{}');
  creditor_amounts := coalesce(creditor_amounts, '{}');

  while array_length(debtor_ids, 1) is not null
    and array_length(creditor_ids, 1) is not null loop
    v_amount := least(debtor_amounts[1], creditor_amounts[1]);
    from_member_id := debtor_ids[1];
    to_member_id := creditor_ids[1];
    amount_paise := v_amount;
    return next;

    debtor_amounts[1] := debtor_amounts[1] - v_amount;
    creditor_amounts[1] := creditor_amounts[1] - v_amount;
    if debtor_amounts[1] = 0 then
      debtor_ids := case when array_length(debtor_ids, 1) > 1 then debtor_ids[2:] else '{}'::uuid[] end;
      debtor_amounts := case when array_length(debtor_amounts, 1) > 1 then debtor_amounts[2:] else '{}'::bigint[] end;
    end if;
    if creditor_amounts[1] = 0 then
      creditor_ids := case when array_length(creditor_ids, 1) > 1 then creditor_ids[2:] else '{}'::uuid[] end;
      creditor_amounts := case when array_length(creditor_amounts, 1) > 1 then creditor_amounts[2:] else '{}'::bigint[] end;
    end if;
  end loop;
  return;
end;
$$;
