-- Phase 3 — 0001: extensions and shared helpers.
-- DATA_MODEL §2/§11, ARCHITECTURE §9.
--
-- NOTE (local dev): real Supabase provides the `auth` schema
-- (auth.users, auth.uid()). The local test harness creates a minimal
-- `auth` shim (supabase/tests/setup_auth_shim.sql) BEFORE applying
-- migrations; migrations themselves never create it.

create extension if not exists pgcrypto;

-- "Today" is always computed in Asia/Kolkata (PRD R9).
create or replace function public.today_ist()
returns date
language sql
stable
as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

-- Configurable household capacity (DECISIONS.md: default 10).
create or replace function public.household_capacity()
returns integer
language sql
immutable
as $$
  select 10;
$$;

-- NOTE: the membership helpers (is_household_member,
-- is_active_household_member, current_household_member_id) live in
-- 0006_rls.sql — they query household_members, which is created in
-- 0002, and SQL function bodies are validated against existing tables
-- at creation time.

-- Generic updated_at maintenance.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Random 8-char invite code from the PRD alphabet (no I, O, 0, 1).
create or replace function public.generate_invite_code()
returns text
language plpgsql
volatile
as $$
declare
  chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  result text := '';
  i integer;
begin
  for i in 1..8 loop
    result := result || substr(chars, 1 + floor(random() * 32)::integer, 1);
  end loop;
  return result;
end;
$$;

-- Only the hash is ever stored (DATA_MODEL §4.4).
create or replace function public.hash_invite_code(p_code text)
returns text
language sql
immutable
as $$
  select encode(digest(p_code, 'sha256'), 'hex');
$$;
