-- Phase 3 — 0004: settlements, recurring bills, budgets
-- (DATA_MODEL §4.12–§4.17).

create or replace function public.reject_future_settlement_date()
returns trigger
language plpgsql
as $$
begin
  if new.settlement_date > public.today_ist() then
    raise exception 'Settlement date % is in the future (today is % in Asia/Kolkata).',
      new.settlement_date, public.today_ist() using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- 4.12 settlements — explicit payer/payee transfer, never inferred.
create table public.settlements (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  payer_member_id uuid not null,
  payee_member_id uuid not null,
  amount_paise bigint not null check (amount_paise between 1 and 100000000),
  settlement_date date not null,
  note varchar(200),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1 check (version >= 1),
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id),
  constraint settlements_payer_payee_different check (payer_member_id <> payee_member_id),
  constraint settlements_unique_id_household unique (id, household_id),
  constraint settlements_payer_fk
    foreign key (payer_member_id, household_id)
    references public.household_members (id, household_id),
  constraint settlements_payee_fk
    foreign key (payee_member_id, household_id)
    references public.household_members (id, household_id)
);
create trigger settlements_reject_future_date
  before insert or update of settlement_date on public.settlements
  for each row execute function public.reject_future_settlement_date();
create trigger settlements_set_updated_at
  before update on public.settlements
  for each row execute function public.set_updated_at();

-- 4.13 recurring_bill_templates.
create table public.recurring_bill_templates (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  name varchar(120) not null check (char_length(btrim(name)) between 1 and 120),
  amount_paise bigint not null check (amount_paise between 1 and 100000000),
  category_id uuid not null,
  due_day smallint not null check (due_day between 1 and 28),
  split_method text not null check (split_method in ('equal_all', 'equal_selected', 'custom_amounts', 'percentages')),
  split_input jsonb,
  created_by uuid not null references public.profiles (id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint recurring_templates_unique_id_household unique (id, household_id),
  constraint recurring_templates_category_fk
    foreign key (category_id, household_id)
    references public.categories (id, household_id)
);
create trigger recurring_templates_set_updated_at
  before update on public.recurring_bill_templates
  for each row execute function public.set_updated_at();

-- 4.14 recurring_bill_template_members.
create table public.recurring_bill_template_members (
  template_id uuid not null,
  household_id uuid not null,
  household_member_id uuid not null,
  allocation_order integer not null,
  input_value bigint check (input_value is null or input_value >= 0),
  created_at timestamptz not null default now(),
  primary key (template_id, household_member_id),
  constraint rbtm_template_fk
    foreign key (template_id, household_id)
    references public.recurring_bill_templates (id, household_id) on delete cascade,
  constraint rbtm_member_fk
    foreign key (household_member_id, household_id)
    references public.household_members (id, household_id) on delete cascade
);

-- 4.15 recurring_bill_instances — unique (template_id, billing_month)
-- makes monthly draft generation idempotent (PRD R14, E4).
create table public.recurring_bill_instances (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  template_id uuid not null,
  billing_month date not null check (date_trunc('month', billing_month) = billing_month),
  due_date date not null,
  status text not null default 'draft' check (status in ('draft', 'confirmed', 'skipped')),
  amount_paise bigint not null check (amount_paise between 1 and 100000000),
  split_method text not null check (split_method in ('equal_all', 'equal_selected', 'custom_amounts', 'percentages')),
  split_input jsonb,
  created_expense_id uuid unique references public.expenses (id),
  confirmed_by uuid references public.profiles (id),
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recurring_instances_unique_template_month unique (template_id, billing_month),
  constraint recurring_instances_unique_id_household unique (id, household_id),
  constraint recurring_instances_template_fk
    foreign key (template_id, household_id)
    references public.recurring_bill_templates (id, household_id) on delete cascade
);
create trigger recurring_instances_set_updated_at
  before update on public.recurring_bill_instances
  for each row execute function public.set_updated_at();

-- 4.16 recurring_bill_instance_members — per-month participant snapshot.
create table public.recurring_bill_instance_members (
  instance_id uuid not null,
  household_id uuid not null,
  household_member_id uuid not null,
  allocation_order integer not null,
  input_value bigint check (input_value is null or input_value >= 0),
  created_at timestamptz not null default now(),
  primary key (instance_id, household_member_id),
  constraint rbim_instance_fk
    foreign key (instance_id, household_id)
    references public.recurring_bill_instances (id, household_id) on delete cascade,
  constraint rbim_member_fk
    foreign key (household_member_id, household_id)
    references public.household_members (id, household_id) on delete cascade
);

-- 4.17 budgets — spend is the full expense amount per month (DATA_MODEL §4.17).
create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  category_id uuid not null,
  month date not null check (date_trunc('month', month) = month),
  cap_paise bigint not null check (cap_paise between 0 and 100000000),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint budgets_unique_household_category_month unique (household_id, category_id, month),
  constraint budgets_category_fk
    foreign key (category_id, household_id)
    references public.categories (id, household_id) on delete cascade
);
create trigger budgets_set_updated_at
  before update on public.budgets
  for each row execute function public.set_updated_at();
