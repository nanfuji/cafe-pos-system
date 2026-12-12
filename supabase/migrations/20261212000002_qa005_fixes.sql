-- QA_REPORT_005 fixes:
-- QA-005-01 (CRITICAL): Prevent privilege escalation in invite_member_by_email & update_member_role.
-- Performance: Merge profiles select policies into one policy.

create or replace function public.invite_member_by_email(
  p_business uuid,
  p_email text,
  p_role_id uuid,
  p_branch_ids uuid[] default '{}'
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_target uuid;
  v_member_id uuid;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.has_permission(p_business, 'employees.manage') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if not exists (select 1 from public.roles r where r.id = p_role_id and (r.business_id is null or r.business_id = p_business)) then
    raise exception 'invalid role' using errcode = '22023';
  end if;
  -- Prevent privilege escalation: caller cannot assign a role containing permissions they lack
  if exists (
    select 1 from public.role_permissions rp
    where rp.role_id = p_role_id and not private.has_permission(p_business, rp.permission_code)
  ) then
    raise exception 'permission denied: cannot assign higher privileges' using errcode = '42501';
  end if;
  if not private.branches_belong_to_business(p_business, coalesce(p_branch_ids, '{}')) then
    raise exception 'invalid branch selection' using errcode = '22023';
  end if;

  select id into v_target from auth.users where lower(email) = lower(trim(p_email)) limit 1;
  if v_target is null then
    raise exception 'user account not found for that email' using errcode = 'P0002';
  end if;

  insert into public.business_members(business_id, user_id, role_id, branch_ids)
    values (p_business, v_target, p_role_id, coalesce(p_branch_ids, '{}'))
    returning id into v_member_id;

  insert into public.audit_logs(business_id, actor_id, action, table_name, record_id, new_values)
    values (p_business, v_uid, 'member.add', 'business_members', v_member_id::text,
            jsonb_build_object('user_id', v_target, 'role_id', p_role_id, 'branch_ids', coalesce(p_branch_ids, '{}')));

  return v_member_id;
end $$;

create or replace function public.update_member_role(
  p_business uuid,
  p_member_id uuid,
  p_role_id uuid,
  p_branch_ids uuid[],
  p_is_active boolean
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_cur public.business_members;
  v_owner_role uuid;
  v_other_owners int;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.has_permission(p_business, 'employees.manage') then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select * into v_cur from public.business_members where id = p_member_id and business_id = p_business for update;
  if not found then raise exception 'member not found' using errcode = 'P0002'; end if;

  if not exists (select 1 from public.roles r where r.id = p_role_id and (r.business_id is null or r.business_id = p_business)) then
    raise exception 'invalid role' using errcode = '22023';
  end if;

  -- Prevent privilege escalation: cannot assign a role with permissions caller lacks,
  -- nor modify a member who currently holds permissions caller lacks (e.g. admin modifying owner).
  if exists (
    select 1 from public.role_permissions rp
    where rp.role_id = p_role_id and not private.has_permission(p_business, rp.permission_code)
  ) or exists (
    select 1 from public.role_permissions rp
    where rp.role_id = v_cur.role_id and not private.has_permission(p_business, rp.permission_code)
  ) then
    raise exception 'permission denied: cannot modify higher privileges' using errcode = '42501';
  end if;

  if not private.branches_belong_to_business(p_business, coalesce(p_branch_ids, '{}')) then
    raise exception 'invalid branch selection' using errcode = '22023';
  end if;

  select id into v_owner_role from public.roles where business_id is null and key = 'owner';
  if v_cur.role_id = v_owner_role and (p_role_id <> v_owner_role or not p_is_active) then
    select count(*) into v_other_owners from public.business_members
      where business_id = p_business and role_id = v_owner_role and is_active and id <> v_cur.id;
    if v_other_owners = 0 then
      raise exception 'cannot remove the last active owner' using errcode = '22023';
    end if;
  end if;

  update public.business_members
    set role_id = p_role_id, branch_ids = coalesce(p_branch_ids, '{}'), is_active = p_is_active, updated_at = now()
    where id = v_cur.id;

  insert into public.audit_logs(business_id, actor_id, action, table_name, record_id, old_values, new_values)
    values (p_business, v_uid, 'member.update', 'business_members', v_cur.id::text,
            jsonb_build_object('role_id', v_cur.role_id, 'branch_ids', v_cur.branch_ids, 'is_active', v_cur.is_active),
            jsonb_build_object('role_id', p_role_id, 'branch_ids', coalesce(p_branch_ids, '{}'), 'is_active', p_is_active));
end $$;

-- Merge profiles select policies to avoid multiple_permissive_policies warning
drop policy if exists profiles_select on public.profiles;
drop policy if exists profiles_select_coworkers on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (
    id = (select auth.uid())
    or exists (
      select 1 from public.business_members m
      where m.user_id = public.profiles.id
        and private.has_permission(m.business_id, 'employees.manage')
    )
  );
