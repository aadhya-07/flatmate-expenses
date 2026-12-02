-- Phase 9–11 — 0012: receipt scan jobs (OCR), household version (realtime polling).
--
-- Phase 3 created receipt_scan_jobs tied to an attachment (scan an
-- already-saved expense's receipt). Phase 9 also scans BEFORE an
-- expense exists (Add Expense → scan receipt → prefilled form → user
-- confirms). A scan-before-expense has no attachment yet, so
-- attachment_id becomes nullable and the uploaded file's storage_path
-- is recorded on the job instead; when the user confirms the expense,
-- the existing create_expense_attachment function attaches that same
-- path. OCR output is untrusted suggestions only (DATA_MODEL §4.11):
-- it never creates or updates an expense on its own.
--
-- household_version is the realtime-polling primitive (Phase 10):
-- a cheap hash of "what changed" for a household. Clients poll it and
-- refetch only when it moves. It carries no financial data.
-- Schema change: never edit an applied migration (BUILD_PLAN rule 5).

alter table public.receipt_scan_jobs
  alter column attachment_id drop not null;
alter table public.receipt_scan_jobs
  add column if not exists storage_path text;

create or replace function public.create_receipt_scan_job(
  p_storage_path text,
  p_original_filename text,
  p_mime_type text,
  p_size_bytes bigint
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_household_id uuid;
  v_job_id uuid;
begin
  -- The caller must be an active member; the household is derived
  -- from the caller's session, never from client input.
  select hm.household_id into v_household_id
  from public.household_members hm
  where hm.user_id = auth.uid() and hm.status = 'active'
  limit 1;
  if v_household_id is null then
    raise exception 'You do not have an active household.' using errcode = 'P0001';
  end if;
  if p_mime_type not in ('image/jpeg', 'image/png', 'image/webp', 'image/gif') then
    raise exception 'Receipt must be a JPEG, PNG, WebP or GIF image.' using errcode = 'P0001';
  end if;
  if p_size_bytes is null or p_size_bytes < 1 or p_size_bytes > 5242880 then
    raise exception 'Receipt must be between 1 byte and 5 MB.' using errcode = 'P0001';
  end if;
  if p_storage_path is null or btrim(p_storage_path) = '' then
    raise exception 'Receipt storage path is required.' using errcode = 'P0001';
  end if;
  if p_original_filename is null or char_length(btrim(p_original_filename)) > 255 then
    raise exception 'Receipt filename must be at most 255 characters.' using errcode = 'P0001';
  end if;
  insert into public.receipt_scan_jobs
    (household_id, uploaded_by, attachment_id, status, provider, storage_path)
  values
    (v_household_id, auth.uid(), null, 'queued', 'tesseract-local', p_storage_path)
  returning id into v_job_id;
  insert into public.audit_events
    (household_id, actor_user_id, entity_type, entity_id, action, after_data)
  values
    (v_household_id, auth.uid(), 'receipt_scan_job', v_job_id, 'created',
     jsonb_build_object('original_filename', p_original_filename, 'provider', 'tesseract-local'));
  return v_job_id;
end;
$$;

create or replace function public.complete_receipt_scan_job(
  p_job_id uuid,
  p_status text,
  p_extracted_data jsonb,
  p_error_code text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.receipt_scan_jobs%rowtype;
begin
  select * into v_job from public.receipt_scan_jobs j where j.id = p_job_id;
  if not found then
    raise exception 'Scan job not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_job.household_id);
  if p_status not in ('completed', 'failed') then
    raise exception 'Scan can only complete as completed or failed.' using errcode = 'P0001';
  end if;
  if v_job.status not in ('queued', 'processing') then
    raise exception 'Scan job is already finished.' using errcode = 'P0001';
  end if;
  -- Extracted data is untrusted suggestions: cap its size so a rogue
  -- payload cannot bloat the row.
  if p_extracted_data is not null and octet_length(p_extracted_data::text) > 65536 then
    raise exception 'Extracted data is too large.' using errcode = 'P0001';
  end if;
  update public.receipt_scan_jobs
  set status = p_status,
      extracted_data = p_extracted_data,
      error_code = p_error_code,
      completed_at = now()
  where id = p_job_id;
  insert into public.audit_events
    (household_id, actor_user_id, entity_type, entity_id, action, after_data)
  values
    (v_job.household_id, auth.uid(), 'receipt_scan_job', p_job_id, 'updated',
     jsonb_build_object('status', p_status, 'error_code', p_error_code));
end;
$$;

create or replace function public.cancel_receipt_scan_job(p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.receipt_scan_jobs%rowtype;
begin
  select * into v_job from public.receipt_scan_jobs j where j.id = p_job_id;
  if not found then
    raise exception 'Scan job not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_job.household_id);
  if v_job.status not in ('queued', 'processing') then
    raise exception 'Scan job is already finished.' using errcode = 'P0001';
  end if;
  update public.receipt_scan_jobs
  set status = 'cancelled', completed_at = now()
  where id = p_job_id;
end;
$$;

-- Cheap "what changed" hash for a household (Phase 10 polling).
-- Membership-checked; returns no financial data, only a hash.
create or replace function public.household_version(p_household_id uuid)
returns text
language sql
security definer
set search_path = public
as $$
  select md5(
    coalesce((select string_agg(
      t.kind || ':' || t.n::text || ':' || to_char(t.m, 'YYYY-MM-DD"T"HH24:MI:SS.US'),
      '|' order by t.kind)
      from (
        select 'expenses' as kind, count(*) as n, max(updated_at) as m from public.expenses where household_id = p_household_id
        union all
        select 'settlements', count(*), max(updated_at) from public.settlements where household_id = p_household_id
        union all
        select 'instances', count(*), max(updated_at) from public.recurring_bill_instances where household_id = p_household_id
        union all
        select 'members', count(*), greatest(max(joined_at), max(left_at), max(created_at)) from public.household_members where household_id = p_household_id
        union all
        select 'attachments', count(*), max(created_at) from public.expense_attachments where household_id = p_household_id
      ) t), '')
  )
  from public.household_members hm
  where hm.household_id = p_household_id
    and hm.user_id = auth.uid()
    and hm.status = 'active'
  having count(*) > 0
$$;

-- Grants (mirrors the pattern in 0009/0011: explicit, per-function).
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.create_receipt_scan_job(text, text, text, bigint) to authenticated';
    execute 'grant execute on function public.complete_receipt_scan_job(uuid, text, jsonb, text) to authenticated';
    execute 'grant execute on function public.cancel_receipt_scan_job(uuid) to authenticated';
    execute 'grant execute on function public.household_version(uuid) to authenticated';
  end if;
end $$;
