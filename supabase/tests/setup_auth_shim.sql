-- Test harness only — NEVER ship this in a migration.
-- Real Supabase provides the `auth` and `storage` schemas. A bare local
-- Postgres does not, so the harness creates minimal stand-ins BEFORE
-- the migrations run:
--   * auth.users(id) + auth.uid() reading the session GUC
--     app.current_user_id (set per test user with set_config).
--   * Roles anon / authenticated / service_role (NOLOGIN; tests use
--     SET ROLE from the postgres superuser to exercise RLS).
--   * storage.buckets / storage.objects so the private receipt bucket
--     and its policies in 0007 can be created and tested.
-- Run order: setup_auth_shim.sql -> migrations/*.sql -> phase3.sql

create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  email text,
  created_at timestamptz not null default now()
);

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('app.current_user_id', true), '')::uuid;
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin;
  end if;
end $$;

grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;

create schema if not exists storage;
grant usage on schema storage to anon, authenticated, service_role;
create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text not null references storage.buckets (id),
  name text not null,
  owner uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  metadata jsonb
);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to authenticated;
grant select on storage.buckets to authenticated;
