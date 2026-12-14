-- 1. Grant full admin permissions to owner, admin, and manager roles
insert into public.role_permissions(role_id, permission_code)
select r.id, p.code
from public.roles r
cross join public.permissions p
where r.key in ('owner', 'admin', 'manager')
  and (r.key = 'owner' or p.code <> 'subscriptions.manage')
on conflict do nothing;

-- 2. Delete register expense RPC
create or replace function public.delete_register_expense(p_expense_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_exp public.register_expenses;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into v_exp from public.register_expenses where id = p_expense_id for update;
  if not found then raise exception 'expense not found' using errcode = 'P0002'; end if;
  if not (private.has_permission(v_exp.business_id, 'payments.process')
          and private.can_access_branch(v_exp.business_id, v_exp.branch_id)) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  delete from public.register_expenses where id = p_expense_id;

  insert into public.audit_logs(business_id, branch_id, actor_id, action, table_name, record_id, old_values)
    values (v_exp.business_id, v_exp.branch_id, v_uid, 'register_expense.delete', 'register_expenses', p_expense_id::text,
            jsonb_build_object('amount', v_exp.amount, 'description', v_exp.description, 'shift_date', v_exp.shift_date));
end $$;

-- 3. Remove (delete) a team member from a business
create or replace function public.remove_business_member(
  p_business uuid,
  p_member_id uuid
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_mem public.business_members;
  v_admin_count int;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.has_permission(p_business, 'employees.manage') then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select * into v_mem from public.business_members
    where id = p_member_id and business_id = p_business for update;
  if not found then raise exception 'member not found' using errcode = 'P0002'; end if;
  if v_mem.user_id = v_uid then
    raise exception 'you cannot delete your own account from the business' using errcode = '22023';
  end if;

  select count(*) into v_admin_count
    from public.business_members bm
    join public.roles r on r.id = bm.role_id
    where bm.business_id = p_business and bm.is_active and r.key in ('owner', 'admin', 'manager') and bm.id <> p_member_id;
  if v_admin_count = 0 then
    raise exception 'business must keep at least one active admin/owner' using errcode = '22023';
  end if;

  delete from public.business_members where id = p_member_id and business_id = p_business;

  insert into public.audit_logs(business_id, actor_id, action, table_name, record_id, old_values)
    values (p_business, v_uid, 'member.delete', 'business_members', p_member_id::text,
            jsonb_build_object('user_id', v_mem.user_id, 'role_id', v_mem.role_id));
end $$;

-- 4. Soft-delete a cafe / business
create or replace function public.delete_business(p_business uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz public.businesses;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.has_permission(p_business, 'business.manage') then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select * into v_biz from public.businesses where id = p_business and deleted_at is null for update;
  if not found then raise exception 'business not found' using errcode = 'P0002'; end if;

  update public.businesses set deleted_at = now(), updated_at = now() where id = p_business;

  insert into public.audit_logs(business_id, actor_id, action, table_name, record_id, old_values)
    values (p_business, v_uid, 'business.delete', 'businesses', p_business::text,
            jsonb_build_object('name', v_biz.name));
end $$;

-- 5. Employee shifts / time clock tracking
create table if not exists public.employee_shifts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  clock_in_at timestamptz not null default now(),
  clock_out_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_employee_shifts_biz_in
  on public.employee_shifts(business_id, clock_in_at desc);
create index if not exists idx_employee_shifts_open
  on public.employee_shifts(business_id, user_id) where clock_out_at is null;

alter table public.employee_shifts enable row level security;

drop policy if exists "employee_shifts_select" on public.employee_shifts;
create policy "employee_shifts_select" on public.employee_shifts
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or private.has_permission(business_id, 'employees.manage')
    or private.has_permission(business_id, 'reports.view')
  );

create or replace function public.clock_in_shift(p_business uuid, p_branch uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_existing uuid;
  v_id uuid;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not exists (
    select 1 from public.business_members
    where business_id = p_business and user_id = v_uid and is_active
  ) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select id into v_existing from public.employee_shifts
    where business_id = p_business and user_id = v_uid and clock_out_at is null
    order by clock_in_at desc limit 1;
  if found then
    return v_existing;
  end if;

  insert into public.employee_shifts(business_id, branch_id, user_id)
    values (p_business, p_branch, v_uid)
    returning id into v_id;
  return v_id;
end $$;

create or replace function public.clock_out_shift(p_business uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then return; end if;
  update public.employee_shifts
    set clock_out_at = now()
    where business_id = p_business and user_id = v_uid and clock_out_at is null;
end $$;
