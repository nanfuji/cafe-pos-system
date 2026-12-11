-- QA_REPORT_001 fixes: M-1 (soft-delete), M-2 (column-level update), M-3 (create_business abuse).

-- M-1: soft-deleted businesses grant no access. (create or replace keeps existing grants.)
create or replace function private.is_member(p_business uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.business_members m
    join public.businesses b on b.id = m.business_id and b.deleted_at is null
    where m.business_id = p_business and m.user_id = (select auth.uid()) and m.is_active);
$$;

create or replace function private.has_permission(p_business uuid, p_perm text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.business_members m
    join public.businesses b on b.id = m.business_id and b.deleted_at is null
    join public.role_permissions rp on rp.role_id = m.role_id
    where m.business_id = p_business and m.user_id = (select auth.uid()) and m.is_active
      and rp.permission_code = p_perm);
$$;

create or replace function private.can_access_branch(p_business uuid, p_branch uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.business_members m
    join public.businesses b on b.id = m.business_id and b.deleted_at is null
    where m.business_id = p_business and m.user_id = (select auth.uid()) and m.is_active
      and (cardinality(m.branch_ids) = 0 or p_branch = any(m.branch_ids)));
$$;

-- M-2: owners may edit only safe columns directly; currency/timezone/deleted_at/created_by via future RPCs.
revoke update on public.businesses from authenticated;
grant update (name, business_type, settings) on public.businesses to authenticated;
alter table public.businesses
  add constraint businesses_currency_fmt check (currency ~ '^[A-Z]{3}$'),
  add constraint businesses_type_fmt check (business_type ~ '^[a-z_]{1,40}$');

-- M-3: cap businesses per user, reject anonymous sign-ins.
create or replace function public.create_business(p_name text, p_business_type text default 'coffee_shop')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_biz uuid; v_owner uuid;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'anonymous users cannot create businesses' using errcode = '42501';
  end if;
  if p_name is null or char_length(trim(p_name)) not between 1 and 120 then
    raise exception 'invalid name' using errcode = '22023';
  end if;
  if p_business_type is null or p_business_type !~ '^[a-z_]{1,40}$' then
    raise exception 'invalid business type' using errcode = '22023';
  end if;
  if (select count(*) from public.businesses where created_by = v_uid and deleted_at is null) >= 5 then
    raise exception 'business limit reached' using errcode = '54000';
  end if;
  select id into v_owner from public.roles where business_id is null and key = 'owner';
  insert into public.businesses(name, business_type, created_by) values (trim(p_name), p_business_type, v_uid) returning id into v_biz;
  insert into public.branches(business_id, name) values (v_biz, 'Main Branch');
  insert into public.business_members(business_id, user_id, role_id) values (v_biz, v_uid, v_owner);
  insert into public.audit_logs(business_id, actor_id, action, table_name, record_id, new_values)
    values (v_biz, v_uid, 'business.create', 'businesses', v_biz::text, jsonb_build_object('name', trim(p_name)));
  return v_biz;
end $$;
