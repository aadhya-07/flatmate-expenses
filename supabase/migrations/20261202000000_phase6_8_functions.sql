-- Phase 6–8 — 0011: receipt attachments + recurring instance edits.
--
-- Phase 3 gave us settlement/recurring functions, but two writes had no
-- trusted path: expense attachments (SELECT-only RLS, no write policy)
-- and per-instance edits (instances/instance_members are SELECT-only).
-- Both land here as SECURITY DEFINER functions that derive the actor
-- from auth.uid(), validate, and audit in the same transaction
-- (ARCHITECTURE §8.1). Direct table writes stay limited to the
-- configuration tables (categories, templates, budgets) per §9 grants.
--
-- Receipt storage: Supabase Storage private bucket `receipts` (created
-- in 0006) in Supabase mode; in local-dev mode the app writes files to
-- a gitignored on-disk directory and records the same storage_path
-- shape here. Either way the metadata row is created only through
-- this function, so a cross-household attachment is impossible.

create or replace function public.create_expense_attachment(
  p_expense_id uuid,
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
  v_exp public.expenses%rowtype;
  v_attachment_id uuid;
begin
  select * into v_exp from public.expenses e where e.id = p_expense_id;
  if not found then
    raise exception 'Expense not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_exp.household_id);
  if v_exp.deleted_at is not null then
    raise exception 'Cannot attach a receipt to a deleted expense.' using errcode = 'P0001';
  end if;
  -- Images only, 5 MB max (mirrors src/domains/receipts validation).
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

  insert into public.expense_attachments
    (household_id, expense_id, storage_path, original_filename, mime_type, size_bytes, uploaded_by)
  values
    (v_exp.household_id, p_expense_id, p_storage_path, btrim(p_original_filename), p_mime_type, p_size_bytes, auth.uid())
  returning id into v_attachment_id;

  perform public.audit_insert(
    v_exp.household_id, 'expense_attachment', v_attachment_id, 'created', null,
    jsonb_build_object(
      'expense_id', p_expense_id, 'original_filename', p_original_filename,
      'mime_type', p_mime_type, 'size_bytes', p_size_bytes));

  return v_attachment_id;
end;
$$;

-- Soft-delete an attachment. The expense is untouched (PRD §5.4 /
-- BUILD_PLAN Phase 7 acceptance).
create or replace function public.delete_expense_attachment(p_attachment_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_att public.expense_attachments%rowtype;
begin
  select * into v_att from public.expense_attachments a where a.id = p_attachment_id for update;
  if not found then
    raise exception 'Receipt attachment not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_att.household_id);
  if v_att.deleted_at is not null then
    raise exception 'Receipt attachment is already deleted.' using errcode = 'P0001';
  end if;

  update public.expense_attachments
  set deleted_at = now()
  where id = p_attachment_id;

  perform public.audit_insert(
    v_att.household_id, 'expense_attachment', p_attachment_id, 'deleted',
    jsonb_build_object('expense_id', v_att.expense_id),
    jsonb_build_object('deleted_at', now()));
end;
$$;

-- Edit one month's draft instance without touching the template
-- (PRD §5.5 / DATA_MODEL §4.15): amount and/or participant snapshot.
-- Draft only; confirming still goes through confirm_recurring_instance,
-- which recomputes shares and refuses a second confirmation.
create or replace function public.update_recurring_instance(
  p_instance_id uuid,
  p_amount_paise bigint default null,
  p_participants jsonb default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inst public.recurring_bill_instances%rowtype;
  v_before jsonb;
  v_amount bigint;
begin
  select * into v_inst from public.recurring_bill_instances i where i.id = p_instance_id for update;
  if not found then
    raise exception 'Recurring bill instance not found.' using errcode = 'P0001';
  end if;
  perform public.require_active_member(v_inst.household_id);
  if v_inst.status <> 'draft' then
    raise exception 'Only a draft instance can be edited (current status: %).', v_inst.status
      using errcode = 'P0001';
  end if;

  v_amount := coalesce(p_amount_paise, v_inst.amount_paise);
  if v_amount < 1 or v_amount > 100000000 then
    raise exception 'Instance amount must be between 1 and 100,000,000 paise.' using errcode = 'P0001';
  end if;

  v_before := jsonb_build_object('amount_paise', v_inst.amount_paise, 'status', v_inst.status);

  if p_participants is not null then
    -- Participants must belong to this household and be eligible;
    -- allocate_shares raises on empty/duplicate/bad custom or
    -- percentage totals, so the snapshot can never be un-splittable.
    perform public.assert_participants_eligible(
      v_inst.household_id,
      (select jsonb_agg(jsonb_build_object('member_id', elem ->> 'member_id'))
         from jsonb_array_elements(p_participants) elem),
      v_inst.due_date);
    perform count(*) from public.allocate_shares(v_amount, v_inst.split_method, p_participants);

    delete from public.recurring_bill_instance_members
    where instance_id = p_instance_id;
    insert into public.recurring_bill_instance_members
      (instance_id, household_id, household_member_id, allocation_order, input_value)
    select p_instance_id, v_inst.household_id,
           (elem ->> 'member_id')::uuid,
           (elem ->> 'allocation_order')::integer,
           case when elem ->> 'input_value' is null then null
                else (elem ->> 'input_value')::bigint end
    from jsonb_array_elements(p_participants) elem;
  end if;

  update public.recurring_bill_instances
  set amount_paise = v_amount
  where id = p_instance_id;

  perform public.audit_insert(
    v_inst.household_id, 'recurring_bill_instance', p_instance_id, 'updated', v_before,
    jsonb_build_object('amount_paise', v_amount, 'status', 'draft'));
end;
$$;

-- New functions were created after the 0009 grant pass; grant execute
-- explicitly (guarded: the `authenticated` role exists on Supabase,
-- not in a bare local Postgres).
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.create_expense_attachment(uuid, text, text, text, bigint) to authenticated';
    execute 'grant execute on function public.delete_expense_attachment(uuid) to authenticated';
    execute 'grant execute on function public.update_recurring_instance(uuid, bigint, jsonb) to authenticated';
  end if;
end $$;
