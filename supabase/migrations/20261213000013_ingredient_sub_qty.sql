-- Move substitute consumption quantity onto ingredients so it is configured under Inventory -> Enable Sub Price

alter table public.ingredients
  add column if not exists substitute_qty numeric(14,3) check (substitute_qty is null or substitute_qty > 0);

grant update (substitute_qty) on public.ingredients to authenticated;

create or replace function public.create_order(
  p_branch uuid,
  p_idempotency_key text,
  p_items jsonb,
  p_payment jsonb,
  p_discount_bps int default 0,
  p_notes text default null,
  p_discount_amount bigint default 0
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid;
  v_tax_bps int;
  v_tax_incl boolean;
  v_svc_bps int;
  v_existing public.orders;
  v_pay public.payments;
  v_order uuid;
  v_receipt bigint;
  v_subtotal bigint := 0;
  v_disc bigint := 0;
  v_net bigint;
  v_svc bigint;
  v_base bigint;
  v_tax bigint;
  v_total bigint;
  v_tendered bigint;
  v_change bigint := 0;
  v_method text;
  v_ref text;
  v_ver text;
  v_item jsonb;
  v_prod public.products;
  v_qty int;
  v_delta bigint;
  v_unit bigint;
  v_line bigint;
  v_item_disc_bps int;
  v_item_disc bigint;
  v_disc_label text;
  v_choice_ids uuid[];
  v_sub_ing_id uuid;
  v_sub_ing public.ingredients;
  v_addon_ids uuid[];
  v_addon_id uuid;
  v_addon_ing public.ingredients;
  v_opts jsonb;
  v_lines jsonb := '[]'::jsonb;
  g record;
  r record;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if p_idempotency_key is null or length(p_idempotency_key) < 8 then raise exception 'invalid idempotency key' using errcode = '22023'; end if;
  if p_items is null or jsonb_array_length(p_items) = 0 then raise exception 'empty order' using errcode = '22023'; end if;

  select b.business_id, biz.tax_basis_points, biz.tax_inclusive, biz.service_charge_basis_points
    into v_biz, v_tax_bps, v_tax_incl, v_svc_bps
    from public.branches b join public.businesses biz on biz.id = b.business_id
    where b.id = p_branch and b.is_active;
  if v_biz is null then raise exception 'branch not found' using errcode = '22023'; end if;
  if not private.has_permission(v_biz, 'orders.create') then raise exception 'permission denied' using errcode = '42501'; end if;

  select * into v_existing from public.orders where business_id = v_biz and idempotency_key = p_idempotency_key;
  if found then
    select * into v_pay from public.payments where order_id = v_existing.id order by created_at desc limit 1;
    return jsonb_build_object('order_id', v_existing.id, 'receipt_no', v_existing.receipt_no,
      'subtotal', v_existing.subtotal, 'discount', v_existing.discount, 'service_charge', v_existing.service_charge,
      'tax', v_existing.tax, 'total', v_existing.total,
      'tendered', coalesce(v_pay.tendered, v_existing.total), 'change', coalesce(v_pay.change_given, 0), 'duplicate', true);
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_prod from public.products
      where id = (v_item ->> 'product_id')::uuid and business_id = v_biz and archived_at is null and is_available;
    if not found then raise exception 'product unavailable' using errcode = '22023'; end if;

    v_qty := (v_item ->> 'quantity')::int;
    if v_qty is null or v_qty < 1 or v_qty > 999 then raise exception 'invalid quantity' using errcode = '22023'; end if;

    select coalesce(array_agg(x::uuid), '{}') into v_choice_ids
      from jsonb_array_elements_text(coalesce(v_item -> 'choice_ids', '[]'::jsonb)) x;

    select coalesce(sum(oc.price_delta), 0),
           coalesce(jsonb_agg(jsonb_build_object('group', og.name, 'name', oc.name, 'price_delta', oc.price_delta))
                    filter (where oc.id is not null), '[]'::jsonb)
      into v_delta, v_opts
      from public.option_choices oc
      join public.option_groups og on og.id = oc.group_id
      where oc.id = any(v_choice_ids) and og.product_id = v_prod.id and oc.is_available;

    if jsonb_array_length(v_opts) <> coalesce(array_length(v_choice_ids, 1), 0) then
      raise exception 'invalid option choice' using errcode = '22023';
    end if;

    for g in select og.id, og.is_required, og.is_multi,
                    (select count(*) from public.option_choices oc where oc.group_id = og.id and oc.id = any(v_choice_ids)) as n
             from public.option_groups og where og.product_id = v_prod.id loop
      if g.n > 1 and not g.is_multi then raise exception 'too many choices in group' using errcode = '22023'; end if;
      if g.is_required and g.n = 0 then raise exception 'required option missing' using errcode = '22023'; end if;
    end loop;

    v_sub_ing_id := nullif(v_item ->> 'substitute_ingredient_id', '')::uuid;
    v_sub_ing := null;
    if v_sub_ing_id is not null then
      select * into v_sub_ing from public.ingredients
        where id = v_sub_ing_id and business_id = v_biz and archived_at is null and substitute_price is not null;
      if not found then raise exception 'invalid substitute ingredient' using errcode = '22023'; end if;
      v_delta := v_delta + v_sub_ing.substitute_price;
      v_opts := v_opts || jsonb_build_object(
        'group', 'Substitute',
        'name', 'Sub ' || v_sub_ing.name,
        'price_delta', v_sub_ing.substitute_price,
        'ingredient_id', v_sub_ing_id,
        'qty', v_sub_ing.substitute_qty
      );
    end if;

    -- Inventory-backed extras / add-ons (e.g. Extra Espresso Shot)
    select coalesce(array_agg(x::uuid), '{}') into v_addon_ids
      from jsonb_array_elements_text(coalesce(v_item -> 'addon_ingredient_ids', '[]'::jsonb)) x;
    foreach v_addon_id in array v_addon_ids loop
      select * into v_addon_ing from public.ingredients
        where id = v_addon_id and business_id = v_biz and archived_at is null and addon_price is not null;
      if not found then raise exception 'invalid add-on ingredient' using errcode = '22023'; end if;
      v_delta := v_delta + v_addon_ing.addon_price;
      v_opts := v_opts || jsonb_build_object('group', 'Extra', 'name', 'Extra ' || v_addon_ing.name, 'price_delta', v_addon_ing.addon_price, 'ingredient_id', v_addon_id, 'qty', coalesce(v_addon_ing.addon_qty, 1));
    end loop;

    v_unit := v_prod.price + v_delta;
    v_line := v_unit * v_qty;
    v_subtotal := v_subtotal + v_line;

    v_item_disc_bps := coalesce((v_item ->> 'discount_bps')::int, 0);
    if v_item_disc_bps not between 0 and 10000 then raise exception 'invalid item discount' using errcode = '22023'; end if;
    if v_item_disc_bps > 0 then
      if not private.has_permission(v_biz, 'discounts.apply') then raise exception 'permission denied' using errcode = '42501'; end if;
      v_item_disc := (v_line * v_item_disc_bps * 2 + 10000) / 20000;
      v_disc := v_disc + v_item_disc;
      v_disc_label := trim(trailing '.' from trim(trailing '0' from to_char(v_item_disc_bps / 100.0, 'FM999.00')));
      v_opts := v_opts || jsonb_build_object('group', 'Discount', 'name', v_disc_label || '% Off', 'price_delta', -v_item_disc);
    end if;

    v_lines := v_lines || jsonb_build_object(
      'product_id', v_prod.id,
      'name', v_prod.name,
      'unit', v_unit,
      'qty', v_qty,
      'opts', v_opts,
      'note', left(v_item ->> 'note', 200),
      'line', v_line,
      'sub_ing_id', v_sub_ing_id,
      'sub_qty', coalesce(v_sub_ing.substitute_qty, v_prod.substitute_qty)
    );
  end loop;

  if p_discount_bps is null or p_discount_bps not between 0 and 10000 then raise exception 'invalid discount' using errcode = '22023'; end if;
  if p_discount_amount is null or p_discount_amount < 0 then raise exception 'invalid discount amount' using errcode = '22023'; end if;
  if p_discount_bps > 0 or p_discount_amount > 0 then
    if not private.has_permission(v_biz, 'discounts.apply') then raise exception 'permission denied' using errcode = '42501'; end if;
    if p_discount_amount > 0 then
      v_disc := least(v_disc + p_discount_amount, v_subtotal);
    else
      v_disc := least(v_disc + ((v_subtotal - v_disc) * p_discount_bps * 2 + 10000) / 20000, v_subtotal);
    end if;
  end if;

  v_net := v_subtotal - v_disc;
  v_svc := (v_net * v_svc_bps * 2 + 10000) / 20000;
  v_base := v_net + v_svc;
  if v_tax_incl then
    v_tax := v_base - ((v_base * 10000 * 2 + (10000 + v_tax_bps)) / ((10000 + v_tax_bps) * 2));
    v_total := v_base;
  else
    v_tax := (v_base * v_tax_bps * 2 + 10000) / 20000;
    v_total := v_base + v_tax;
  end if;

  v_method := p_payment ->> 'method';
  if v_method is null or v_method not in ('cash','gcash','maya','card_external') then raise exception 'invalid payment method' using errcode = '22023'; end if;
  if v_method = 'cash' then
    v_tendered := (p_payment ->> 'tendered')::bigint;
    if v_tendered is null or v_tendered < v_total then raise exception 'insufficient payment' using errcode = '22023'; end if;
    v_change := v_tendered - v_total; v_ver := 'cash'; v_ref := null;
  else
    v_ref := nullif(trim(p_payment ->> 'reference'), '');
    if v_ref is null or char_length(v_ref) > 64 then raise exception 'payment reference required' using errcode = '22023'; end if;
    v_tendered := v_total; v_ver := 'manual';
  end if;

  v_receipt := private.next_receipt_no(p_branch);
  insert into public.orders(business_id, branch_id, cashier_id, receipt_no, status, subtotal, discount, service_charge, tax, total, notes, idempotency_key)
    values (v_biz, p_branch, v_uid, v_receipt, 'completed', v_subtotal, v_disc, v_svc, v_tax, v_total, left(p_notes, 500), p_idempotency_key)
    returning id into v_order;

  insert into public.order_items(order_id, business_id, product_id, product_name, unit_price, quantity, options, note, line_total)
    select v_order, v_biz, (x ->> 'product_id')::uuid, x ->> 'name', (x ->> 'unit')::bigint,
           (x ->> 'qty')::int, x -> 'opts', x ->> 'note', (x ->> 'line')::bigint
      from jsonb_array_elements(v_lines) x;

  insert into public.payments(order_id, business_id, method, amount, tendered, change_given, verification, reference, created_by)
    values (v_order, v_biz, v_method, v_total, v_tendered, v_change, v_ver, v_ref, v_uid);

  for r in (
    with base_deduct as (
      select ri.ingredient_id, ri.quantity * (line_el ->> 'qty')::int as q
      from jsonb_array_elements(v_lines) line_el
      join public.recipe_items ri on ri.product_id = (line_el ->> 'product_id')::uuid
      join public.ingredients ing on ing.id = ri.ingredient_id
      where nullif(line_el ->> 'sub_ing_id', '') is null
         or lower(ing.name) not like '%milk%'
    ),
    sub_deduct as (
      select (line_el ->> 'sub_ing_id')::uuid as ingredient_id,
             coalesce(
               nullif(line_el ->> 'sub_qty', '')::numeric,
               (select sum(ri.quantity) from public.recipe_items ri
                join public.ingredients ing on ing.id = ri.ingredient_id
                where ri.product_id = (line_el ->> 'product_id')::uuid and lower(ing.name) like '%milk%'),
               180
             ) * (line_el ->> 'qty')::int as q
      from jsonb_array_elements(v_lines) line_el
      where nullif(line_el ->> 'sub_ing_id', '') is not null
    ),
    addon_deduct as (
      select (opt ->> 'ingredient_id')::uuid as ingredient_id,
             coalesce((opt ->> 'qty')::numeric, 1) * (line_el ->> 'qty')::int as q
      from jsonb_array_elements(v_lines) line_el,
           jsonb_array_elements(line_el -> 'opts') opt
      where opt ->> 'group' = 'Extra'
    ),
    all_deduct as (
      select ingredient_id, q from base_deduct
      union all
      select ingredient_id, q from sub_deduct
      union all
      select ingredient_id, q from addon_deduct
    )
    select ingredient_id, sum(q) as q from all_deduct group by ingredient_id
  ) loop
    insert into public.stock_levels(business_id, branch_id, ingredient_id, quantity)
      values (v_biz, p_branch, r.ingredient_id, -r.q)
      on conflict (branch_id, ingredient_id) do update
        set quantity = public.stock_levels.quantity - r.q, updated_at = now();
    insert into public.inventory_movements(business_id, branch_id, ingredient_id, delta, reason, order_id, actor_id)
      values (v_biz, p_branch, r.ingredient_id, -r.q, 'sale', v_order, v_uid);
  end loop;

  if v_disc > 0 then
    insert into public.audit_logs(business_id, branch_id, actor_id, action, table_name, record_id, new_values)
      values (v_biz, p_branch, v_uid, 'order.discount', 'orders', v_order::text,
              jsonb_build_object('discount_bps', p_discount_bps, 'discount_amount', p_discount_amount, 'discount', v_disc));
  end if;

  return jsonb_build_object('order_id', v_order, 'receipt_no', v_receipt, 'subtotal', v_subtotal, 'discount', v_disc,
    'service_charge', v_svc, 'tax', v_tax, 'total', v_total, 'tendered', v_tendered, 'change', v_change, 'duplicate', false);
end $$;

-- Update partial refund in cancel_or_refund_order to prefer opt->>'qty' (from ingredients.substitute_qty)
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
  v_new_status text;
  v_refund_amt bigint := 0;
  v_all_refunded boolean;
  v_item record;
  v_sub_id uuid;
  v_sub_qty numeric;
  r record;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if p_action not in ('cancelled', 'refunded') then raise exception 'invalid action' using errcode = '22023'; end if;

  select * into v_ord from public.orders where id = p_order for update;
  if not found then raise exception 'order not found' using errcode = '22023'; end if;
  if not private.has_permission(v_ord.business_id, 'orders.refund') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if v_ord.status in ('cancelled', 'refunded') then
    raise exception 'order already %', v_ord.status using errcode = '22023';
  end if;

  if p_item_ids is null or array_length(p_item_ids, 1) is null then
    v_new_status := p_action;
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
    v_new_status := case when coalesce(v_all_refunded, false) then 'refunded' else 'partial_refund' end;
    update public.orders set status = v_new_status where id = v_ord.id;
  end if;

  if v_new_status = 'refunded' then
    update public.payments set verification = 'refunded' where order_id = v_ord.id;
  end if;
  insert into public.refunds(order_id, business_id, amount, reason, actor_id)
    values (v_ord.id, v_ord.business_id, v_refund_amt, left(p_reason, 200), v_uid);
  insert into public.audit_logs(business_id, branch_id, actor_id, action, table_name, record_id, old_values, new_values)
    values (v_ord.business_id, v_ord.branch_id, v_uid, 'order.' || p_action, 'orders', v_ord.id::text,
            jsonb_build_object('status', v_ord.status),
            jsonb_build_object('status', v_new_status, 'refund_amount', v_refund_amt, 'reason', p_reason, 'item_ids', p_item_ids));

  return jsonb_build_object('order_id', v_ord.id, 'status', v_new_status, 'refund_amount', v_refund_amt);
end $$;
