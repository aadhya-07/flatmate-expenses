-- Phase 3 — 0002: core tables (DATA_MODEL §4.1–§4.7).
-- Household-aware composite foreign keys throughout: a member, category
-- or group from household B can never be referenced by a row in
-- household A, even by direct table writes.

-- 4.1 profiles — one row per authenticated user.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name varchar(50) not null check (char_length(btrim(display_name)) between 1 and 50),
  upi_id varchar(255) check (upi_id is null or upi_id ~ '^[^@\s]+@[^@\s]+$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- 4.2 households — the security and accounting boundary.
create table public.households (
  id uuid primary key default gen_random_uuid(),
  name varchar(60) not null check (char_length(btrim(name)) between 1 and 60),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create trigger households_set_updated_at
  before update on public.households
  for each row execute function public.set_updated_at();

-- 4.3 household_members — membership history. Never deleted on leave.
-- One row per (household, user); rejoining is not in v1 (DECISIONS.md).
create table public.household_members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  status text not null default 'active' check (status in ('active', 'inactive')),
  created_at timestamptz not null default now(),
  constraint household_members_left_at_consistent
    check ((status = 'active' and left_at is null)
        or (status = 'inactive' and left_at is not null)),
  constraint household_members_unique_pair unique (household_id, user_id),
  -- Composite-FK target: (id, household_id) is unique.
  constraint household_members_unique_id_household unique (id, household_id)
);
-- One active household per user in v1 (DATA_MODEL §4.3, PRD §8).
create unique index household_members_one_active_household_per_user
  on public.household_members (user_id) where status = 'active';

-- 4.4 household_invites — hash only, never the raw code.
create table public.household_invites (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  code_hash text not null unique,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  max_uses integer check (max_uses is null or max_uses > 0),
  use_count integer not null default 0 check (use_count >= 0)
);

-- 4.5 categories.
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  name varchar(40) not null check (char_length(btrim(name)) between 1 and 40),
  icon text,
  color text,
  sort_order integer not null,
  archived_at timestamptz,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint categories_unique_id_household unique (id, household_id)
);
-- Case-insensitive uniqueness among non-archived categories (DATA_MODEL §4.5).
create unique index categories_unique_active_name
  on public.categories (household_id, lower(name)) where archived_at is null;
create trigger categories_set_updated_at
  before update on public.categories
  for each row execute function public.set_updated_at();

-- 4.6 participant_groups — DECISIONS.md: group name limit 50 (DATA_MODEL).
create table public.participant_groups (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  name varchar(50) not null check (char_length(btrim(name)) between 1 and 50),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint participant_groups_unique_id_household unique (id, household_id)
);
create trigger participant_groups_set_updated_at
  before update on public.participant_groups
  for each row execute function public.set_updated_at();

-- 4.7 participant_group_members.
create table public.participant_group_members (
  participant_group_id uuid not null,
  household_id uuid not null,
  household_member_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (participant_group_id, household_member_id),
  constraint pgm_group_fk
    foreign key (participant_group_id, household_id)
    references public.participant_groups (id, household_id) on delete cascade,
  constraint pgm_member_fk
    foreign key (household_member_id, household_id)
    references public.household_members (id, household_id) on delete cascade
);
