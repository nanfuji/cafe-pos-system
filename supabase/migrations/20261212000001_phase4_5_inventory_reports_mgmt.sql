-- Phase 4 & 5: Inventory adjustments, order cancel/refund, dashboard reporting, employee/branch/settings RPCs.

alter table public.inventory_movements
  add column if not exists note text check (char_length(note) <= 200);

-- ------------------------------------------------------------ Inventory: adjust_stock
create or replace function public.adjust_stock(
  p_branch uuid,
  p_ingredient uuid,
  p_delta numeric,
  p_reason text,
  p_note text default null
)
returns numeric language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid;
  v_new_qty numeric(14,3);
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;

  select b.business_id into v_biz from public.branches b
    join public.businesses biz on biz.id = b.business_id and biz.deleted_at is null
    where b.id = p_branch and b.is_active;
  if v_biz is null then raise exception 'branch not found' using errcode = 'P0002'; end if;

  if not (private.has_permission(v_biz, 'inventory.manage') and private.can_access_branch(v_biz, p_branch)) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  if not exists (select 1 from public.ingredients i where i.id = p_ingredient and i.business_id = v_biz and i.archived_at is null) then
    raise exception 'ingredient not found' using errcode = 'P0002';
  end if;

  if p_reason not in ('adjustment', 'restock', 'waste') then
    raise exception 'invalid adjustment reason' using errcode = '22023';
  end if;
  if p_delta is null or p_delta = 0 then
    raise exception 'delta must be non-zero' using errcode = '22023';
  end if;
  if p_reason = 'restock' and p_delta <= 0 then
    raise exception 'restock delta must be positive' using errcode = '22023';
  end if;
  if p_reason = 'waste' and p_delta >= 0 then
    raise exception 'waste delta must be negative' using errcode = '22023';
  end if;
  if p_note is not null and char_length(p_note) > 200 then
    raise exception 'note too long' using errcode = '22023';
  end if;

  insert into public.stock_levels(business_id, branch_id, ingredient_id, quantity)
    values (v_biz, p_branch, p_ingredient, p_delta)
    on conflict (branch_id, ingredient_id) do update
      set quantity = public.stock_levels.quantity + p_delta, updated_at = now()
    returning quantity into v_new_qty;

  insert into public.inventory_movements(business_id, branch_id, ingredient_id, delta, reason, actor_id, note)
    values (v_biz, p_branch, p_ingredient, p_delta, p_reason, v_uid, nullif(trim(p_note), ''));

  insert into public.audit_logs(business_id, branch_id, actor_id, action, table_name, record_id, new_values)
    values (v_biz, p_branch, v_uid, 'inventory.' || p_reason, 'stock_levels', p_ingredient::text,
            jsonb_build_object('delta', p_delta, 'new_quantity', v_new_qty, 'note', nullif(trim(p_note), '')));

  return v_new_qty;
end $$;
revoke all on function public.adjust_stock(uuid, uuid, numeric, text, text) from public, anon;
grant execute on function public.adjust_stock(uuid, uuid, numeric, text, text) to authenticated;

-- ------------------------------------------------------------ Orders: cancel_or_refund_order
create or replace function public.cancel_or_refund_order(
  p_order uuid,
  p_action text,
  p_reason text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_ord public.orders;
  v_new_status text;
  r record;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if p_action not in ('cancel', 'refund') then raise exception 'invalid action' using errcode = '22023'; end if;

  select * into v_ord from public.orders where id = p_order for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;

  if not (private.has_permission(v_ord.business_id, 'orders.manage')
          and private.can_access_branch(v_ord.business_id, v_ord.branch_id)) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  if v_ord.status <> 'completed' then
    raise exception 'order already %', v_ord.status using errcode = '22023';
  end if;

  v_new_status := case when p_action = 'cancel' then 'cancelled' else 'refunded' end;
  update public.orders set status = v_new_status where id = v_ord.id;

  -- Restore recipe stock atomically
  for r in select ri.ingredient_id, sum(ri.quantity * oi.quantity) q
           from public.order_items oi join public.recipe_items ri on ri.product_id = oi.product_id
           where oi.order_id = v_ord.id group by ri.ingredient_id loop
    insert into public.stock_levels(business_id, branch_id, ingredient_id, quantity)
      values (v_ord.business_id, v_ord.branch_id, r.ingredient_id, r.q)
      on conflict (branch_id, ingredient_id) do update
        set quantity = public.stock_levels.quantity + r.q, updated_at = now();
    insert into public.inventory_movements(business_id, branch_id, ingredient_id, delta, reason, order_id, actor_id, note)
      values (v_ord.business_id, v_ord.branch_id, r.ingredient_id, r.q, 'refund', v_ord.id, v_uid, left(p_reason, 200));
  end loop;

  insert into public.audit_logs(business_id, branch_id, actor_id, action, table_name, record_id, old_values, new_values)
    values (v_ord.business_id, v_ord.branch_id, v_uid, 'order.' || p_action, 'orders', v_ord.id::text,
            jsonb_build_object('status', v_ord.status, 'total', v_ord.total),
            jsonb_build_object('status', v_new_status, 'reason', nullif(trim(p_reason), '')));

  return jsonb_build_object('order_id', v_ord.id, 'status', v_new_status);
end $$;
revoke all on function public.cancel_or_refund_order(uuid, text, text) from public, anon;
grant execute on function public.cancel_or_refund_order(uuid, text, text) to authenticated;

-- ------------------------------------------------------------ Reports: get_dashboard_summary
create or replace function public.get_dashboard_summary(
  p_branch uuid,
  p_start timestamptz,
  p_end timestamptz
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid;
  v_sales bigint;
  v_count bigint;
  v_avg bigint;
  v_payments jsonb;
  v_top jsonb;
  v_low_stock int;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;

  select b.business_id into v_biz from public.branches b
    join public.businesses biz on biz.id = b.business_id and biz.deleted_at is null
    where b.id = p_branch;
  if v_biz is null then raise exception 'branch not found' using errcode = 'P0002'; end if;

  if not (private.has_permission(v_biz, 'reports.view') and private.can_access_branch(v_biz, p_branch)) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select coalesce(sum(o.total), 0), count(*)::bigint
    into v_sales, v_count
    from public.orders o
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end;

  v_avg := case when v_count > 0 then v_sales / v_count else 0 end;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_payments
  from (
    select p.method, p.verification, count(*)::bigint as count, coalesce(sum(p.amount), 0)::bigint as total
    from public.payments p
    join public.orders o on o.id = p.order_id
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end
    group by p.method, p.verification
    order by total desc
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_top
  from (
    select oi.product_name, sum(oi.quantity)::bigint as qty, coalesce(sum(oi.line_total), 0)::bigint as revenue
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end
    group by oi.product_name
    order by revenue desc, qty desc
    limit 5
  ) t;

  select count(*)::int into v_low_stock
  from public.ingredients i
  left join public.stock_levels sl on sl.ingredient_id = i.id and sl.branch_id = p_branch
  where i.business_id = v_biz and i.archived_at is null
    and coalesce(sl.quantity, 0) <= i.low_stock_threshold;

  return jsonb_build_object(
    'total_sales', v_sales,
    'order_count', v_count,
    'avg_order_value', v_avg,
    'payment_breakdown', v_payments,
    'top_products', v_top,
    'low_stock_count', v_low_stock
  );
end $$;
revoke all on function public.get_dashboard_summary(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.get_dashboard_summary(uuid, timestamptz, timestamptz) to authenticated;

-- ------------------------------------------------------------ Management: business settings & employees
create or replace function public.update_business_settings(
  p_business uuid,
  p_tax_bps int,
  p_tax_inclusive boolean,
  p_service_charge_bps int,
  p_currency text,
  p_timezone text
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_old jsonb;
  v_new jsonb;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.has_permission(p_business, 'business.manage') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if p_tax_bps not between 0 and 10000 or p_service_charge_bps not between 0 and 10000 then
    raise exception 'invalid rate' using errcode = '22023';
  end if;
  if p_currency is null or p_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid currency' using errcode = '22023';
  end if;
  if p_timezone is null or char_length(trim(p_timezone)) not between 1 and 64 then
    raise exception 'invalid timezone' using errcode = '22023';
  end if;

  select jsonb_build_object('currency', currency, 'timezone', timezone, 'settings', settings)
    into v_old from public.businesses where id = p_business and deleted_at is null;
  if not found then raise exception 'business not found' using errcode = 'P0002'; end if;

  v_new := jsonb_build_object(
    'tax_bps', p_tax_bps,
    'tax_inclusive', p_tax_inclusive,
    'service_charge_bps', p_service_charge_bps
  );

  update public.businesses
    set currency = p_currency, timezone = trim(p_timezone), settings = settings || v_new, updated_at = now()
    where id = p_business;

  insert into public.audit_logs(business_id, actor_id, action, table_name, record_id, old_values, new_values)
    values (p_business, v_uid, 'business.settings_update', 'businesses', p_business::text,
            v_old, jsonb_build_object('currency', p_currency, 'timezone', trim(p_timezone), 'settings', v_new));
end $$;
revoke all on function public.update_business_settings(uuid, int, boolean, int, text, text) from public, anon;
grant execute on function public.update_business_settings(uuid, int, boolean, int, text, text) to authenticated;

-- Helper: validate every branch_id belongs to p_business (L-2)
create function private.branches_belong_to_business(p_business uuid, p_branch_ids uuid[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(cardinality(p_branch_ids), 0) = 0
    or (select count(*) from public.branches b
        where b.business_id = p_business and b.id = any(p_branch_ids)) = cardinality(p_branch_ids);
$$;
revoke all on function private.branches_belong_to_business(uuid, uuid[]) from public, anon;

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
revoke all on function public.invite_member_by_email(uuid, text, uuid, uuid[]) from public, anon;
grant execute on function public.invite_member_by_email(uuid, text, uuid, uuid[]) to authenticated;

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
  if not private.branches_belong_to_business(p_business, coalesce(p_branch_ids, '{}')) then
    raise exception 'invalid branch selection' using errcode = '22023';
  end if;

  -- L-3: last-owner guard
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
revoke all on function public.update_member_role(uuid, uuid, uuid, uuid[], boolean) from public, anon;
grant execute on function public.update_member_role(uuid, uuid, uuid, uuid[], boolean) to authenticated;

-- Allow managers with employees.manage to read profiles of members in the same business
create policy profiles_select_coworkers on public.profiles for select to authenticated
  using (exists (
    select 1 from public.business_members m
    where m.user_id = public.profiles.id
      and private.has_permission(m.business_id, 'employees.manage')
  ));
