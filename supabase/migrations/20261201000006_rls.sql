-- Phase 3 — 0007: Row Level Security (DATA_MODEL §11, ARCHITECTURE §9).
--
-- Rules:
-- * Household data is readable by any member of that household,
--   including former members (read-only history, DECISIONS.md).
-- * Only ACTIVE members may create new records.
-- * Expenses, shares, settlements, attachments, scan jobs and
--   recurring instances are NEVER written directly by clients: they
--   change only through the SECURITY DEFINER functions in 0009, which
--   bypass RLS. They have SELECT policies only.
-- * Categories, participant groups, budgets and recurring templates
--   are low-risk configuration and may be written directly by active
--   members; their changes are audited by trigger (0005).
-- * Audit events are readable by household members, never writable
--   through RLS (functions insert; the immutability trigger blocks
--   UPDATE/DELETE).

-- Membership helpers used by RLS policies. SECURITY DEFINER so policy
-- checks against household_members do not recurse into that table's
-- own policies (DATA_MODEL §11, ARCHITECTURE §9).
create or replace function public.is_household_member(p_household_id uuid, p_user_id uuid default auth.uid())
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.household_members hm
    where hm.household_id = p_household_id
      and hm.user_id = p_user_id
  );
$$;

create or replace function public.is_active_household_member(p_household_id uuid, p_user_id uuid default auth.uid())
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.household_members hm
    where hm.household_id = p_household_id
      and hm.user_id = p_user_id
      and hm.status = 'active'
  );
$$;

-- The caller's household_members row id for a household, or NULL.
create or replace function public.current_household_member_id(p_household_id uuid, p_user_id uuid default auth.uid())
returns uuid
language sql
security definer
stable
set search_path = public
as $$
  select hm.id from public.household_members hm
  where hm.household_id = p_household_id
    and hm.user_id = p_user_id
    and hm.status = 'active'
  limit 1;
$$;

alter table public.profiles enable row level security;
alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.household_invites enable row level security;
alter table public.categories enable row level security;
alter table public.participant_groups enable row level security;
alter table public.participant_group_members enable row level security;
alter table public.expenses enable row level security;
alter table public.expense_shares enable row level security;
alter table public.expense_attachments enable row level security;
alter table public.receipt_scan_jobs enable row level security;
alter table public.settlements enable row level security;
alter table public.recurring_bill_templates enable row level security;
alter table public.recurring_bill_template_members enable row level security;
alter table public.recurring_bill_instances enable row level security;
alter table public.recurring_bill_instance_members enable row level security;
alter table public.budgets enable row level security;
alter table public.audit_events enable row level security;

-- profiles: self, or a member of a household you share.
create policy profiles_select on public.profiles for select using (
  id = auth.uid()
  or exists (
    select 1 from public.household_members hm
    where hm.user_id = profiles.id
      and public.is_household_member(hm.household_id)
  )
);
create policy profiles_insert_self on public.profiles for insert
  with check (id = auth.uid());
create policy profiles_update_self on public.profiles for update using (id = auth.uid());

-- households: read by members; all writes go through functions.
create policy households_select on public.households for select using (
  public.is_household_member(id)
);

-- household_members: read by members of the household.
create policy household_members_select on public.household_members for select using (
  public.is_household_member(household_id)
);

-- household_invites: read by members; redemption only via function.
create policy household_invites_select on public.household_invites for select using (
  public.is_household_member(household_id)
);

-- categories.
create policy categories_select on public.categories for select using (
  public.is_household_member(household_id)
);
create policy categories_write_active on public.categories for all using (
  public.is_active_household_member(household_id)
) with check (
  public.is_active_household_member(household_id)
);

-- participant_groups and their members.
create policy participant_groups_select on public.participant_groups for select using (
  public.is_household_member(household_id)
);
create policy participant_groups_write_active on public.participant_groups for all using (
  public.is_active_household_member(household_id)
) with check (
  public.is_active_household_member(household_id)
);
create policy participant_group_members_select on public.participant_group_members for select using (
  exists (
    select 1 from public.participant_groups g
    where g.id = participant_group_members.participant_group_id
      and public.is_household_member(g.household_id)
  )
);
create policy participant_group_members_write_active on public.participant_group_members for all using (
  exists (
    select 1 from public.participant_groups g
    where g.id = participant_group_members.participant_group_id
      and public.is_active_household_member(g.household_id)
  )
) with check (
  exists (
    select 1 from public.participant_groups g
    where g.id = participant_group_members.participant_group_id
      and public.is_active_household_member(g.household_id)
  )
);

-- expenses and shares: SELECT only; writes via functions.
create policy expenses_select on public.expenses for select using (
  public.is_household_member(household_id)
);
create policy expense_shares_select on public.expense_shares for select using (
  exists (
    select 1 from public.expenses e
    where e.id = expense_shares.expense_id
      and public.is_household_member(e.household_id)
  )
);

-- attachments and scan jobs: SELECT only; writes via functions.
create policy expense_attachments_select on public.expense_attachments for select using (
  public.is_household_member(household_id)
);
create policy receipt_scan_jobs_select on public.receipt_scan_jobs for select using (
  public.is_household_member(household_id)
);

-- settlements: SELECT only; writes via functions.
create policy settlements_select on public.settlements for select using (
  public.is_household_member(household_id)
);

-- recurring templates: read by members, written by active members.
create policy recurring_templates_select on public.recurring_bill_templates for select using (
  public.is_household_member(household_id)
);
create policy recurring_templates_write_active on public.recurring_bill_templates for all using (
  public.is_active_household_member(household_id)
) with check (
  public.is_active_household_member(household_id)
);
create policy recurring_template_members_select on public.recurring_bill_template_members for select using (
  exists (
    select 1 from public.recurring_bill_templates t
    where t.id = recurring_bill_template_members.template_id
      and public.is_household_member(t.household_id)
  )
);
create policy recurring_template_members_write_active on public.recurring_bill_template_members for all using (
  exists (
    select 1 from public.recurring_bill_templates t
    where t.id = recurring_bill_template_members.template_id
      and public.is_active_household_member(t.household_id)
  )
) with check (
  exists (
    select 1 from public.recurring_bill_templates t
    where t.id = recurring_bill_template_members.template_id
      and public.is_active_household_member(t.household_id)
  )
);

-- recurring instances: SELECT only; generation/confirmation via functions.
create policy recurring_instances_select on public.recurring_bill_instances for select using (
  public.is_household_member(household_id)
);
create policy recurring_instance_members_select on public.recurring_bill_instance_members for select using (
  exists (
    select 1 from public.recurring_bill_instances i
    where i.id = recurring_bill_instance_members.instance_id
      and public.is_household_member(i.household_id)
  )
);

-- budgets: read by members, written by active members.
create policy budgets_select on public.budgets for select using (
  public.is_household_member(household_id)
);
create policy budgets_write_active on public.budgets for all using (
  public.is_active_household_member(household_id)
) with check (
  public.is_active_household_member(household_id)
);

-- audit_events: read by members, never written through RLS.
create policy audit_events_select on public.audit_events for select using (
  public.is_household_member(household_id)
);

-- Private receipt bucket + storage policies. Guarded: the storage
-- schema exists on Supabase, not in a bare local Postgres. Object
-- paths are <household_id>/<expense_id>/<filename>; the first path
-- segment is the household the object belongs to.
do $$
begin
  if exists (select 1 from information_schema.tables
             where table_schema = 'storage' and table_name = 'buckets')
     and exists (select 1 from information_schema.tables
             where table_schema = 'storage' and table_name = 'objects') then
    insert into storage.buckets (id, name, public)
    values ('receipts', 'receipts', false)
    on conflict (id) do nothing;

    execute $pol$
      create policy receipts_select on storage.objects for select using (
        bucket_id = 'receipts'
        and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
        and public.is_household_member((split_part(name, '/', 1))::uuid)
      )
    $pol$;
    execute $pol$
      create policy receipts_write_active on storage.objects for all using (
        bucket_id = 'receipts'
        and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
        and public.is_active_household_member((split_part(name, '/', 1))::uuid)
      ) with check (
        bucket_id = 'receipts'
        and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
        and public.is_active_household_member((split_part(name, '/', 1))::uuid)
      )
    $pol$;
  end if;
end $$;
