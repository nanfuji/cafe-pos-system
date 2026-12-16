-- Phase A & B: Partial refund accounting fix, 1-hour session inactivity TTL,
-- revoke anon EXECUTE on SECURITY DEFINER RPCs, and drop 9 prefix-duplicate indexes.

-- 1. Fix partial refund accounting in cancel_or_refund_order
create or replace function public.cancel_or_refund_order(
  p_order uuid,
  p_action text,
  p_reason text default null,
  p_item_ids uuid[] default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_ord public.orders;
  v_action text;
  v_new_status text;
  v_refund_amt bigint := 0;
  v_all_refunded boolean;
  v_item record;
  v_sub_id uuid;
  v_sub_qty numeric;
  r record;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  v_action := case
    when p_action in ('cancel', 'cancelled') then 'cancelled'
    when p_action in ('refund', 'refunded') then 'refunded'
    else null
  end;
  if v_action is null then raise exception 'invalid action' using errcode = '22023'; end if;

  select * into v_ord from public.orders where id = p_order for update;
  if not found then raise exception 'order not found' using errcode = '22023'; end if;
  if not private.has_permission(v_ord.business_id, 'orders.manage') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if v_ord.status in ('cancelled', 'refunded') then
    raise exception 'order already %', v_ord.status using errcode = '22023';
  end if;

  if p_item_ids is null or array_length(p_item_ids, 1) is null then
    v_new_status := v_action;
    v_refund_amt := greatest(0, v_ord.total - v_ord.refunded_amount);
    update public.order_items set is_refunded = true where order_id = v_ord.id;
    update public.orders
      set status = v_new_status,
          refunded_amount = total
      where id = v_ord.id;

    for r in select im.ingredient_id, abs(sum(im.delta)) as q
             from public.inventory_movements im
             where im.order_id = v_ord.id and im.reason = 'sale'
             group by im.ingredient_id loop
      insert into public.stock_levels(business_id, branch_id, ingredient_id, quantity)
        values (v_ord.business_id, v_ord.branch_id, r.ingredient_id, r.q)
        on conflict (branch_id, ingredient_id) do update
          set quantity = public.stock_levels.quantity + r.q, updated_at = now();
      insert into public.inventory_movements(business_id, branch_id, ingredient_id, delta, reason, order_id, actor_id, note)
        values (v_ord.business_id, v_ord.branch_id, r.ingredient_id, r.q, 'refund', v_ord.id, v_uid, left(p_reason, 200));
    end loop;
  else
    for v_item in select * from public.order_items where order_id = v_ord.id and id = any(p_item_ids) and not is_refunded for update loop
      update public.order_items set is_refunded = true where id = v_item.id;
      v_refund_amt := v_refund_amt + greatest(0, v_item.line_total + coalesce((
        select sum((opt ->> 'price_delta')::bigint) from jsonb_array_elements(v_item.options) opt where (opt ->> 'group') = 'Discount'
      ), 0));

      select nullif(opt ->> 'ingredient_id', '')::uuid, nullif(opt ->> 'qty', '')::numeric
        into v_sub_id, v_sub_qty
        from jsonb_array_elements(v_item.options) opt where (opt ->> 'group') = 'Substitute' limit 1;
      if v_sub_qty is null then
        select substitute_qty into v_sub_qty from public.products where id = v_item.product_id;
      end if;

      for r in select ri.ingredient_id, ri.quantity * v_item.quantity as q
               from public.recipe_items ri
               join public.ingredients ing on ing.id = ri.ingredient_id
               where ri.product_id = v_item.product_id
                 and (v_sub_id is null or lower(ing.name) not like '%milk%') loop
        insert into public.stock_levels(business_id, branch_id, ingredient_id, quantity)
          values (v_ord.business_id, v_ord.branch_id, r.ingredient_id, r.q)
          on conflict (branch_id, ingredient_id) do update
            set quantity = public.stock_levels.quantity + r.q, updated_at = now();
        insert into public.inventory_movements(business_id, branch_id, ingredient_id, delta, reason, order_id, actor_id, note)
          values (v_ord.business_id, v_ord.branch_id, r.ingredient_id, r.q, 'refund', v_ord.id, v_uid, left(p_reason, 200));
      end loop;

      if v_sub_id is not null then
        v_sub_qty := coalesce(v_sub_qty, 180) * v_item.quantity;
        insert into public.stock_levels(business_id, branch_id, ingredient_id, quantity)
          values (v_ord.business_id, v_ord.branch_id, v_sub_id, v_sub_qty)
          on conflict (branch_id, ingredient_id) do update
            set quantity = public.stock_levels.quantity + v_sub_qty, updated_at = now();
        insert into public.inventory_movements(business_id, branch_id, ingredient_id, delta, reason, order_id, actor_id, note)
          values (v_ord.business_id, v_ord.branch_id, v_sub_id, v_sub_qty, 'refund', v_ord.id, v_uid, left(p_reason, 200));
      end if;

      for r in select (opt ->> 'ingredient_id')::uuid as ingredient_id,
                      coalesce((opt ->> 'qty')::numeric, 1) * v_item.quantity as q
               from jsonb_array_elements(v_item.options) opt
               where opt ->> 'group' = 'Extra' and nullif(opt ->> 'ingredient_id', '') is not null loop
        insert into public.stock_levels(business_id, branch_id, ingredient_id, quantity)
          values (v_ord.business_id, v_ord.branch_id, r.ingredient_id, r.q)
          on conflict (branch_id, ingredient_id) do update
            set quantity = public.stock_levels.quantity + r.q, updated_at = now();
        insert into public.inventory_movements(business_id, branch_id, ingredient_id, delta, reason, order_id, actor_id, note)
          values (v_ord.business_id, v_ord.branch_id, r.ingredient_id, r.q, 'refund', v_ord.id, v_uid, left(p_reason, 200));
      end loop;
    end loop;

    if v_refund_amt = 0 then raise exception 'no refundable items selected' using errcode = '22023'; end if;

    select bool_and(is_refunded) into v_all_refunded from public.order_items where order_id = v_ord.id;
    v_new_status := case when coalesce(v_all_refunded, false) then v_action else 'partial_refund' end;
    update public.orders
      set status = v_new_status,
          refunded_amount = least(total, refunded_amount + v_refund_amt)
      where id = v_ord.id;
  end if;

  insert into public.audit_logs(business_id, branch_id, actor_id, action, table_name, record_id, old_values, new_values)
    values (v_ord.business_id, v_ord.branch_id, v_uid, 'order.' || v_action, 'orders', v_ord.id::text,
            jsonb_build_object('status', v_ord.status, 'refunded_amount', v_ord.refunded_amount),
            jsonb_build_object('status', v_new_status, 'refund_amount', v_refund_amt, 'reason', p_reason, 'item_ids', p_item_ids));

  return jsonb_build_object('order_id', v_ord.id, 'status', v_new_status, 'refund_amount', v_refund_amt);
end $$;

-- 2. Include partial_refund net amounts in get_dashboard_summary
create or replace function public.get_dashboard_summary(
  p_branch uuid,
  p_start timestamptz,
  p_end timestamptz
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid;
  v_tz text;
  v_sales bigint;
  v_count bigint;
  v_avg bigint;
  v_cost bigint;
  v_refunds bigint;
  v_cash_sales bigint;
  v_qr_sales bigint;
  v_payments jsonb;
  v_top jsonb;
  v_trend jsonb;
  v_low_stock int;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;

  select b.business_id, biz.timezone into v_biz, v_tz from public.branches b
    join public.businesses biz on biz.id = b.business_id and biz.deleted_at is null
    where b.id = p_branch;
  if v_biz is null then raise exception 'branch not found' using errcode = 'P0002'; end if;

  if not (private.has_permission(v_biz, 'reports.view') and private.can_access_branch(v_biz, p_branch)) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select coalesce(sum(greatest(0, o.total - o.refunded_amount)), 0), count(*)::bigint
    into v_sales, v_count
    from public.orders o
    where o.branch_id = p_branch and o.status in ('completed', 'partial_refund')
      and o.created_at >= p_start and o.created_at < p_end;

  v_avg := case when v_count > 0 then v_sales / v_count else 0 end;

  select coalesce(sum(coalesce(pc.cost, 0) * oi.quantity), 0) into v_cost
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    left join public.product_costs pc on pc.product_id = oi.product_id
    where o.branch_id = p_branch and o.status in ('completed', 'partial_refund') and not oi.is_refunded
      and o.created_at >= p_start and o.created_at < p_end;

  select coalesce(sum(case when o.status in ('refunded', 'cancelled') and o.refunded_amount = 0 then o.total else o.refunded_amount end), 0)
    into v_refunds
    from public.orders o
    where o.branch_id = p_branch
      and o.created_at >= p_start and o.created_at < p_end;

  select coalesce(sum(least(p.amount, greatest(0, o.total - o.refunded_amount))) filter (where p.method = 'cash'), 0),
         coalesce(sum(least(p.amount, greatest(0, o.total - o.refunded_amount))) filter (where p.method in ('gcash', 'maya')), 0)
    into v_cash_sales, v_qr_sales
    from public.payments p
    join public.orders o on o.id = p.order_id
    where o.branch_id = p_branch and o.status in ('completed', 'partial_refund')
      and o.created_at >= p_start and o.created_at < p_end;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_payments
  from (
    select p.method, p.verification, count(*)::bigint as count,
           coalesce(sum(least(p.amount, greatest(0, o.total - o.refunded_amount))), 0)::bigint as total
    from public.payments p
    join public.orders o on o.id = p.order_id
    where o.branch_id = p_branch and o.status in ('completed', 'partial_refund')
      and o.created_at >= p_start and o.created_at < p_end
    group by p.method, p.verification
    order by total desc
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_top
  from (
    select oi.product_name, sum(oi.quantity)::bigint as qty, coalesce(sum(oi.line_total), 0)::bigint as revenue
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where o.branch_id = p_branch and o.status in ('completed', 'partial_refund') and not oi.is_refunded
      and o.created_at >= p_start and o.created_at < p_end
    group by oi.product_name
    order by revenue desc, qty desc
    limit 5
  ) t;

  select coalesce(jsonb_agg(jsonb_build_object('day', to_char(t.d, 'MM-DD'), 'count', t.count, 'total', t.total) order by t.d asc), '[]'::jsonb)
    into v_trend
  from (
    select (o.created_at at time zone coalesce(v_tz, 'Asia/Manila'))::date as d,
           count(*)::bigint as count,
           coalesce(sum(greatest(0, o.total - o.refunded_amount)), 0)::bigint as total
    from public.orders o
    where o.branch_id = p_branch and o.status in ('completed', 'partial_refund')
      and o.created_at >= p_start and o.created_at < p_end
    group by 1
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
    'total_cost', v_cost,
    'gross_profit', v_sales - v_cost,
    'total_refunds', v_refunds,
    'cash_sales', v_cash_sales,
    'qr_sales', v_qr_sales,
    'payment_breakdown', v_payments,
    'top_products', v_top,
    'sales_trend', v_trend,
    'low_stock_count', v_low_stock
  );
end $$;

-- 3. Include partial_refund net amounts in get_register_summary
create or replace function public.get_register_summary(
  p_branch uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_shift_date date default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid;
  v_tz text;
  v_today date;
  v_today_start timestamptz;
  v_today_end timestamptz;
  v_total_sales bigint;
  v_cash_sales bigint;
  v_qr_sales bigint;
  v_order_count bigint;
  v_petty bigint;
  v_expenses bigint;
  v_today_cash bigint;
  v_today_expenses bigint;
  v_expected_cash bigint;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select b.business_id, coalesce(nullif(biz.timezone, ''), 'Asia/Manila')
    into v_biz, v_tz
    from public.branches b
    join public.businesses biz on biz.id = b.business_id and biz.deleted_at is null
    where b.id = p_branch;
  if v_biz is null then raise exception 'branch not found' using errcode = 'P0002'; end if;
  if not (private.is_member(v_biz) and private.can_access_branch(v_biz, p_branch)) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select coalesce(sum(greatest(0, o.total - o.refunded_amount)), 0), count(*)::bigint
    into v_total_sales, v_order_count
    from public.orders o
    where o.branch_id = p_branch and o.status in ('completed', 'partial_refund')
      and o.created_at >= p_start and o.created_at < p_end;

  select coalesce(sum(least(p.amount, greatest(0, o.total - o.refunded_amount))) filter (where p.method = 'cash'), 0),
         coalesce(sum(least(p.amount, greatest(0, o.total - o.refunded_amount))) filter (where p.method in ('gcash', 'maya')), 0)
    into v_cash_sales, v_qr_sales
    from public.payments p
    join public.orders o on o.id = p.order_id
    where o.branch_id = p_branch and o.status in ('completed', 'partial_refund')
      and o.created_at >= p_start and o.created_at < p_end;

  if p_shift_date is not null then
    select coalesce((select amount from public.petty_cash_entries where branch_id = p_branch and shift_date = p_shift_date), 0)
      into v_petty;
    select coalesce(sum(amount), 0) into v_expenses
      from public.register_expenses
      where branch_id = p_branch and shift_date = p_shift_date;
    v_expected_cash := v_petty + v_cash_sales - v_expenses;
  else
    v_today := (now() at time zone v_tz)::date;
    v_today_start := (v_today::timestamp at time zone v_tz);
    v_today_end := ((v_today + 1)::timestamp at time zone v_tz);

    select coalesce((select amount from public.petty_cash_entries where branch_id = p_branch and shift_date = v_today), 0)
      into v_petty;
    select coalesce(sum(amount), 0) into v_expenses
      from public.register_expenses
      where branch_id = p_branch and shift_date between p_start::date and p_end::date;

    select coalesce(sum(least(p.amount, greatest(0, o.total - o.refunded_amount))) filter (where p.method = 'cash'), 0)
      into v_today_cash
      from public.payments p
      join public.orders o on o.id = p.order_id
      where o.branch_id = p_branch and o.status in ('completed', 'partial_refund')
        and o.created_at >= v_today_start and o.created_at < v_today_end;

    select coalesce(sum(amount), 0) into v_today_expenses
      from public.register_expenses
      where branch_id = p_branch and shift_date = v_today;

    v_expected_cash := v_petty + v_today_cash - v_today_expenses;
  end if;

  return jsonb_build_object(
    'total_sales', v_total_sales,
    'cash_sales', v_cash_sales,
    'qr_sales', v_qr_sales,
    'order_count', v_order_count,
    'petty_cash', v_petty,
    'total_expenses', v_expenses,
    'expected_cash_in_register', v_expected_cash
  );
end $$;

-- 4. Add 1-hour inactivity TTL on user_active_sessions
create or replace function public.claim_active_session(p_session_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_current uuid;
  v_updated_at timestamptz;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;

  select session_token, updated_at into v_current, v_updated_at
    from public.user_active_sessions
    where user_id = v_uid
    for update;

  if not found then
    insert into public.user_active_sessions(user_id, session_token, updated_at)
      values (v_uid, p_session_token, now());
    return true;
  end if;

  if v_current = p_session_token or v_updated_at < now() - interval '1 hour' then
    update public.user_active_sessions
      set session_token = p_session_token, updated_at = now()
      where user_id = v_uid;
    return true;
  end if;

  return false;
end $$;

create or replace function public.verify_active_session(p_session_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_current uuid;
begin
  if v_uid is null then return false; end if;

  select session_token into v_current
    from public.user_active_sessions
    where user_id = v_uid;

  if v_current is not null and v_current = p_session_token then
    update public.user_active_sessions
      set updated_at = now()
      where user_id = v_uid;
    return true;
  end if;

  return false;
end $$;

-- 5. Revoke PUBLIC & anon EXECUTE on SECURITY DEFINER RPCs (keep authenticated)
revoke all on function public.claim_active_session(uuid) from public, anon;
grant execute on function public.claim_active_session(uuid) to authenticated;

revoke all on function public.verify_active_session(uuid) from public, anon;
grant execute on function public.verify_active_session(uuid) to authenticated;

revoke all on function public.release_active_session(uuid) from public, anon;
grant execute on function public.release_active_session(uuid) to authenticated;

revoke all on function public.clock_in_shift(uuid, uuid) from public, anon;
grant execute on function public.clock_in_shift(uuid, uuid) to authenticated;

revoke all on function public.clock_out_shift(uuid) from public, anon;
grant execute on function public.clock_out_shift(uuid) to authenticated;

revoke all on function public.create_order(uuid, uuid, jsonb, jsonb, integer, text, bigint, timestamptz) from public, anon;
grant execute on function public.create_order(uuid, uuid, jsonb, jsonb, integer, text, bigint, timestamptz) to authenticated;

revoke all on function public.delete_business(uuid) from public, anon;
grant execute on function public.delete_business(uuid) to authenticated;

revoke all on function public.delete_register_expense(uuid) from public, anon;
grant execute on function public.delete_register_expense(uuid) to authenticated;

revoke all on function public.remove_business_member(uuid, uuid) from public, anon;
grant execute on function public.remove_business_member(uuid, uuid) to authenticated;

revoke all on function public.rename_business(uuid, text) from public, anon;
grant execute on function public.rename_business(uuid, text) to authenticated;

revoke all on function public.save_product_with_options(uuid, uuid, uuid, text, bigint, boolean, boolean, jsonb, bigint, jsonb, numeric, boolean, boolean, boolean) from public, anon;
grant execute on function public.save_product_with_options(uuid, uuid, uuid, text, bigint, boolean, boolean, jsonb, bigint, jsonb, numeric, boolean, boolean, boolean) to authenticated;

revoke all on function public.cancel_or_refund_order(uuid, text, text, uuid[]) from public, anon;
grant execute on function public.cancel_or_refund_order(uuid, text, text, uuid[]) to authenticated;

revoke all on function public.get_dashboard_summary(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.get_dashboard_summary(uuid, timestamptz, timestamptz) to authenticated;

revoke all on function public.get_register_summary(uuid, timestamptz, timestamptz, date) from public, anon;
grant execute on function public.get_register_summary(uuid, timestamptz, timestamptz, date) to authenticated;

-- 6. Drop 9 prefix-duplicate PostgreSQL indexes
drop index if exists public.order_items_order_idx;
drop index if exists public.order_items_product_idx;
drop index if exists public.payments_order_idx;
drop index if exists public.option_groups_product_idx;
drop index if exists public.option_choices_group_idx;
drop index if exists public.products_category_idx;
drop index if exists public.recipe_items_ingredient_idx;
drop index if exists public.stock_levels_ingredient_idx;
drop index if exists public.inventory_movements_branch_idx;
