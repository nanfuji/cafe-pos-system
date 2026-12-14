-- Fix cancel_or_refund_order to accept 'cancel'/'refund' (as well as 'cancelled'/'refunded')
-- and check 'orders.manage' permission (since 'orders.refund' is not in public.permissions)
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
    v_refund_amt := v_ord.total;
    update public.order_items set is_refunded = true where order_id = v_ord.id;
    update public.orders set status = v_new_status where id = v_ord.id;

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
    update public.orders set status = v_new_status where id = v_ord.id;
  end if;

  if v_new_status = 'refunded' then
    update public.payments set verification = 'refunded' where order_id = v_ord.id;
  end if;
  insert into public.refunds(order_id, business_id, amount, reason, actor_id)
    values (v_ord.id, v_ord.business_id, v_refund_amt, left(p_reason, 200), v_uid);
  insert into public.audit_logs(business_id, branch_id, actor_id, action, table_name, record_id, old_values, new_values)
    values (v_ord.business_id, v_ord.branch_id, v_uid, 'order.' || v_action, 'orders', v_ord.id::text,
            jsonb_build_object('status', v_ord.status),
            jsonb_build_object('status', v_new_status, 'refund_amount', v_refund_amt, 'reason', p_reason, 'item_ids', p_item_ids));

  return jsonb_build_object('order_id', v_ord.id, 'status', v_new_status, 'refund_amount', v_refund_amt);
end $$;
