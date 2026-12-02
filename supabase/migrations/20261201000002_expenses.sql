-- Phase 3 — 0003: expenses, shares, attachments, receipt scans
-- (DATA_MODEL §4.8–§4.11, §5).
--
-- expense_shares carries a denormalised household_id (not in the
-- DATA_MODEL column list) so both of its foreign keys can be
-- household-aware composites. Shares are snapshots: membership changes
-- never rewrite them.

-- Future-date guard. CHECK constraints cannot use now(), so this is a
-- trigger (PRD R10: record_date <= today IST).
create or replace function public.reject_future_expense_date()
returns trigger
language plpgsql
as $$
begin
  if new.expense_date > public.today_ist() then
    raise exception 'Expense date % is in the future (today is % in Asia/Kolkata).',
      new.expense_date, public.today_ist() using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- 4.8 expenses. Merchant limit 120 (DATA_MODEL, DECISIONS.md).
create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  description varchar(120) not null check (char_length(btrim(description)) between 1 and 120),
  merchant_name varchar(120),
  amount_paise bigint not null check (amount_paise between 1 and 100000000),
  expense_date date not null,
  paid_by_member_id uuid not null,
  category_id uuid not null,
  split_method text not null check (split_method in ('equal_all', 'equal_selected', 'custom_amounts', 'percentages')),
  split_input jsonb,
  participant_group_id uuid,
  created_by uuid not null references public.profiles (id),
  updated_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1 check (version >= 1),
  deleted_at timestamptz,
  deleted_by uuid references public.profiles (id),
  constraint expenses_unique_id_household unique (id, household_id),
  constraint expenses_payer_fk
    foreign key (paid_by_member_id, household_id)
    references public.household_members (id, household_id),
  constraint expenses_category_fk
    foreign key (category_id, household_id)
    references public.categories (id, household_id),
  constraint expenses_group_fk
    foreign key (participant_group_id, household_id)
    references public.participant_groups (id, household_id)
);
create trigger expenses_reject_future_date
  before insert or update of expense_date on public.expenses
  for each row execute function public.reject_future_expense_date();
create trigger expenses_set_updated_at
  before update on public.expenses
  for each row execute function public.set_updated_at();

-- 4.9 expense_shares — one row per participant, exact paise shares.
create table public.expense_shares (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null,
  household_id uuid not null,
  household_member_id uuid not null,
  share_paise bigint not null check (share_paise >= 0),
  allocation_order integer not null,
  input_basis_points integer check (input_basis_points is null or input_basis_points between 0 and 10000),
  created_at timestamptz not null default now(),
  constraint expense_shares_unique_participant unique (expense_id, household_member_id),
  constraint expense_shares_unique_order unique (expense_id, allocation_order),
  constraint expense_shares_expense_fk
    foreign key (expense_id, household_id)
    references public.expenses (id, household_id) on delete cascade,
  constraint expense_shares_member_fk
    foreign key (household_member_id, household_id)
    references public.household_members (id, household_id)
);
-- The cross-row invariant SUM(shares) = amount is enforced in the
-- transactional create/update functions (DATA_MODEL §4.9) and verified
-- by tests; a deferred trigger would fire mid-transaction while shares
-- are still being inserted, so the function-level check is authoritative.

-- 4.10 expense_attachments — private storage metadata only.
create table public.expense_attachments (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  expense_id uuid not null,
  storage_path text not null,
  original_filename varchar(255) not null,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif')),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  uploaded_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint expense_attachments_unique_id_household unique (id, household_id),
  constraint expense_attachments_expense_fk
    foreign key (expense_id, household_id)
    references public.expenses (id, household_id) on delete cascade
);

-- 4.11 receipt_scan_jobs — OCR output is untrusted suggestions only.
create table public.receipt_scan_jobs (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  uploaded_by uuid not null references public.profiles (id),
  attachment_id uuid not null,
  status text not null default 'queued'
    check (status in ('queued', 'processing', 'completed', 'failed', 'cancelled')),
  provider text,
  extracted_data jsonb,
  error_code text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint receipt_scan_jobs_attachment_fk
    foreign key (attachment_id, household_id)
    references public.expense_attachments (id, household_id) on delete cascade
);
