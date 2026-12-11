-- Foundation: multi-tenant core, RBAC, audit log, RLS.
-- Additive only (empty project verified 2026-12-11). Free-plan friendly: no extensions, one trigger.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------- tables
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  business_type text not null default 'coffee_shop',
  currency char(3) not null default 'PHP',
  timezone text not null default 'Asia/Manila',
  settings jsonb not null default '{}'::jsonb,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table public.branches (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  address text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, name)
);
create index branches_business_idx on public.branches(business_id);

create table public.permissions (
  code text primary key,
  description text not null
);

-- business_id null = system role template available to every business
create table public.roles (
  id uuid primary key default gen_random_uuid(),
  business_id uuid references public.businesses(id) on delete cascade,
  key text not null,
  name text not null,
  is_system boolean not null default false,
  unique nulls not distinct (business_id, key)
);

create table public.role_permissions (
  role_id uuid not null references public.roles(id) on delete cascade,
  permission_code text not null references public.permissions(code) on delete cascade,
  primary key (role_id, permission_code)
);

create table public.business_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role_id uuid not null references public.roles(id),
  branch_ids uuid[] not null default '{}',  -- empty = all branches
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, user_id)
);
create index business_members_user_idx on public.business_members(user_id) where is_active;

create table public.audit_logs (
  id bigint generated always as identity primary key,
  business_id uuid references public.businesses(id) on delete cascade,
  branch_id uuid,
  actor_id uuid,
  action text not null,
  table_name text,
  record_id text,
  old_values jsonb,
  new_values jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_business_idx on public.audit_logs(business_id, created_at desc);

-- ---------------------------------------------------------------- seed RBAC
insert into public.permissions(code, description) values
 ('business.manage','Edit business settings'),
 ('branches.manage','Manage branches'),
 ('employees.manage','Manage employees and permissions'),
 ('products.manage','Manage products and categories'),
 ('inventory.manage','Manage inventory'),
 ('orders.create','Create orders'),
 ('orders.manage','Cancel/refund and manage orders'),
 ('payments.process','Process payments'),
 ('reports.view','View reports'),
 ('audit.read','Read audit logs'),
 ('subscriptions.manage','Manage subscription');

insert into public.roles(key, name, is_system) values
 ('owner','Owner',true),('admin','Admin',true),('manager','Manager',true),
 ('cashier','Cashier',true),('staff','Staff',true);

insert into public.role_permissions(role_id, permission_code)
select r.id, p.code from public.roles r join public.permissions p on
  (r.key='owner')
  or (r.key='admin' and p.code not in ('business.manage','subscriptions.manage'))
  or (r.key='manager' and p.code in ('products.manage','inventory.manage','orders.create','orders.manage','payments.process','reports.view'))
  or (r.key='cashier' and p.code in ('orders.create','payments.process'))
where r.business_id is null;

-- ---------------------------------------------------------------- helpers
create function private.is_member(p_business uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.business_members m
    where m.business_id = p_business and m.user_id = (select auth.uid()) and m.is_active);
$$;

create function private.has_permission(p_business uuid, p_perm text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.business_members m
    join public.role_permissions rp on rp.role_id = m.role_id
    where m.business_id = p_business and m.user_id = (select auth.uid()) and m.is_active
      and rp.permission_code = p_perm);
$$;

create function private.can_access_branch(p_business uuid, p_branch uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.business_members m
    where m.business_id = p_business and m.user_id = (select auth.uid()) and m.is_active
      and (cardinality(m.branch_ids) = 0 or p_branch = any(m.branch_ids)));
$$;

revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;

-- ---------------------------------------------------------------- RPC: create business
create function public.create_business(p_name text, p_business_type text default 'coffee_shop')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_biz uuid; v_branch uuid; v_owner uuid;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_name is null or char_length(trim(p_name)) = 0 then raise exception 'name required' using errcode = '22023'; end if;
  select id into v_owner from public.roles where business_id is null and key = 'owner';
  insert into public.businesses(name, business_type, created_by) values (trim(p_name), p_business_type, v_uid) returning id into v_biz;
  insert into public.branches(business_id, name) values (v_biz, 'Main Branch') returning id into v_branch;
  insert into public.business_members(business_id, user_id, role_id) values (v_biz, v_uid, v_owner);
  insert into public.audit_logs(business_id, actor_id, action, table_name, record_id, new_values)
    values (v_biz, v_uid, 'business.create', 'businesses', v_biz::text, jsonb_build_object('name', trim(p_name)));
  return v_biz;
end $$;
revoke all on function public.create_business(text, text) from public, anon;
grant execute on function public.create_business(text, text) to authenticated;

-- ---------------------------------------------------------------- profile bootstrap
create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles(id, full_name) values (new.id, new.raw_user_meta_data ->> 'full_name');
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- ---------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.businesses enable row level security;
alter table public.branches enable row level security;
alter table public.permissions enable row level security;
alter table public.roles enable row level security;
alter table public.role_permissions enable row level security;
alter table public.business_members enable row level security;
alter table public.audit_logs enable row level security;

create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy businesses_select on public.businesses for select to authenticated
  using (private.is_member(id));
create policy businesses_update on public.businesses for update to authenticated
  using (private.has_permission(id, 'business.manage'))
  with check (private.has_permission(id, 'business.manage'));

create policy branches_select on public.branches for select to authenticated
  using (private.is_member(business_id));
create policy branches_insert on public.branches for insert to authenticated
  with check (private.has_permission(business_id, 'branches.manage'));
create policy branches_update on public.branches for update to authenticated
  using (private.has_permission(business_id, 'branches.manage'))
  with check (private.has_permission(business_id, 'branches.manage'));

create policy permissions_select on public.permissions for select to authenticated using (true);
create policy roles_select on public.roles for select to authenticated
  using (business_id is null or private.is_member(business_id));
create policy role_permissions_select on public.role_permissions for select to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id
         and (r.business_id is null or private.is_member(r.business_id))));

-- members: users see own row; employee managers see the business. Writes are RPC-only (no write policies).
create policy members_select on public.business_members for select to authenticated
  using (user_id = (select auth.uid()) or private.has_permission(business_id, 'employees.manage'));

-- audit: readable with permission; no insert/update/delete policies => append via definer functions only
create policy audit_select on public.audit_logs for select to authenticated
  using (business_id is not null and private.has_permission(business_id, 'audit.read'));

-- Table grants: strip anon entirely; authenticated gets only what policies allow.
revoke all on all tables in schema public from anon;
revoke insert, delete on public.businesses, public.profiles from authenticated;
revoke insert, update, delete on public.business_members, public.audit_logs,
  public.roles, public.role_permissions, public.permissions from authenticated;
revoke delete on public.branches from authenticated;
alter default privileges in schema public revoke all on tables from anon;
