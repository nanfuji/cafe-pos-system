-- Track transactions originally created while offline so Orders & Register can distinguish them
alter table public.orders
  add column if not exists is_offline boolean not null default false;

grant select (is_offline) on public.orders to authenticated;

drop function if exists public.create_order(uuid, uuid, jsonb, jsonb, integer, text, bigint, timestamptz);

create or replace function public.create_order(
  p_branch uuid,
  p_idempotency_key uuid,
  p_items jsonb,
  p_payment jsonb,
  p_discount_bps int default 0,
  p_notes text default null,
  p_discount_amount bigint default 0,
  p_created_at timestamptz default null,
  p_is_offline boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid; v_set jsonb; v_tax_bps int; v_tax_incl boolean; v_svc_bps int;
  v_ex public.orders; v_ex_pay public.payments; v_order uuid := gen_random_uuid();
  v_created_at timestamptz := least(coalesce(p_created_at, now()), now() + interval '5 minutes');
  v_item jsonb; v_prod public.products; v_qty int; v_ids uuid[]; v_nids int; v_nvalid int;
  v_delta bigint; v_sub_ing_id uuid; v_sub_ing public.ingredients;
  v_addon_ids uuid[]; v_addon_id uuid; v_addon_ing public.ingredients;
  v_unit bigint; v_line bigint; v_item_disc_bps int; v_item_disc bigint; v_disc_label text;
  v_opts jsonb; v_lines jsonb := '[]'::jsonb;
  v_subtotal bigint := 0; v_disc bigint := 0; v_net bigint; v_svc bigint; v_base bigint; v_tax bigint; v_total bigint;
  v_method text; v_tendered bigint; v_change bigint := 0; v_ref text; v_ver text; v_receipt bigint;
  g record; r record; l jsonb;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;

  select b.business_id into v_biz from public.branches b
    join public.businesses biz on biz.id = b.business_id and biz.deleted_at is null
    where b.id = p_branch and b.is_active;
  if v_biz is null then raise exception 'branch not found' using errcode = 'P0002'; end if;
  if not (private.has_permission(v_biz, 'orders.create') and private.has_permission(v_biz, 'payments.process')
          and private.can_access_branch(v_biz, p_branch)) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if p_idempotency_key is null then raise exception 'idempotency key required' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtextextended(v_biz::text || p_idempotency_key::text, 0));
  select * into v_ex from public.orders where business_id = v_biz and idempotency_key = p_idempotency_key;
  if found then
    select * into v_ex_pay from public.payments where order_id = v_ex.id limit 1;
    return jsonb_build_object('order_id', v_ex.id, 'receipt_no', v_ex.receipt_no, 'subtotal', v_ex.subtotal,
      'discount', v_ex.discount, 'service_charge', v_ex.service_charge, 'tax', v_ex.tax, 'total', v_ex.total,
      'tendered', coalesce(v_ex_pay.tendered, v_ex.total), 'change', coalesce(v_ex_pay.change_given, 0), 'duplicate', true);
  end if;

  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'invalid items' using errcode = '22023';
  end if;
  if p_notes is not null and char_length(p_notes) > 500 then raise exception 'notes too long' using errcode = '22023'; end if;

  select settings into v_set from public.businesses where id = v_biz;
  v_tax_bps := coalesce((v_set ->> 'tax_bps')::int, 0);
  v_svc_bps := coalesce((v_set ->> 'service_charge_bps')::int, 0);
  v_tax_incl := coalesce((v_set ->> 'tax_inclusive')::boolean, true);
  if v_tax_bps not between 0 and 10000 or v_svc_bps not between 0 and 10000 then
    raise exception 'invalid business tax settings' using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_qty := (v_item ->> 'quantity')::int;
    if v_qty is null or v_qty not between 1 and 1000 then raise exception 'invalid quantity' using errcode = '22023'; end if;
    select * into v_prod from public.products
      where id = (v_item ->> 'product_id')::uuid and business_id = v_biz and archived_at is null and is_available;
    if not found then raise exception 'product unavailable' using errcode = 'P0002'; end if;

    select coalesce(array_agg(x::uuid), '{}') into v_ids from jsonb_array_elements_text(coalesce(v_item -> 'choice_ids', '[]'::jsonb)) x;
    select count(distinct i) into v_nids from unnest(v_ids) i;
    if v_nids <> cardinality(v_ids) then raise exception 'duplicate choices' using errcode = '22023'; end if;

    select count(*), coalesce(sum(c.price_delta), 0),
           coalesce(jsonb_agg(jsonb_build_object('group', og.name, 'name', c.name, 'price_delta', c.price_delta) order by og.sort_order, c.sort_order), '[]'::jsonb)
      into v_nvalid, v_delta, v_opts
      from public.option_choices c join public.option_groups og on og.id = c.group_id
      where c.id = any(v_ids) and og.product_id = v_prod.id and og.business_id = v_biz and c.is_available;
    if v_nvalid <> cardinality(v_ids) then raise exception 'invalid option choice' using errcode = '22023'; end if;

    for g in select og.id, og.is_required, og.is_multi,
                    (select count(*) from public.option_choices c where c.group_id = og.id and c.id = any(v_ids)) n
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

    select coalesce(array_agg(x::uuid), '{}') into v_addon_ids
      from jsonb_array_elements_text(coalesce(v_item -> 'addon_ingredient_ids', '[]'::jsonb)) x;
    foreach v_addon_id in array v_addon_ids loop
      select * into v_addon_ing from public.ingredients
        where id = v_addon_id and business_id = v_biz and archived_at is null and addon_price is not null;
      if not found then raise exception 'invalid add-on ingredient' using errcode = '22023'; end if;
      v_delta := v_delta + v_addon_ing.addon_price;
      v_opts := v_opts || jsonb_build_object(
        'group', 'Extra',
        'name', 'Extra ' || v_addon_ing.name,
        'price_delta', v_addon_ing.addon_price,
        'ingredient_id', v_addon_id,
        'qty', coalesce(v_addon_ing.addon_qty, 1)
      );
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

  insert into public.receipt_counters(branch_id, last_no) values (p_branch, 1)
    on conflict (branch_id) do update set last_no = public.receipt_counters.last_no + 1
    returning last_no into v_receipt;

  insert into public.orders(id, business_id, branch_id, idempotency_key, receipt_no, subtotal, discount, service_charge, tax, total, cashier_id, notes, created_at, is_offline)
    values (v_order, v_biz, p_branch, p_idempotency_key, v_receipt, v_subtotal, v_disc, v_svc, v_tax, v_total, v_uid, p_notes, v_created_at, coalesce(p_is_offline, false));

  for l in select * from jsonb_array_elements(v_lines) loop
    insert into public.order_items(order_id, business_id, product_id, product_name, unit_price, quantity, options, note, line_total)
      values (v_order, v_biz, (l ->> 'product_id')::uuid, l ->> 'name', (l ->> 'unit')::bigint, (l ->> 'qty')::int,
              l -> 'opts', l ->> 'note', (l ->> 'line')::bigint);
  end loop;

  insert into public.payments(order_id, business_id, method, amount, tendered, change_given, verification, reference, created_by, created_at)
    values (v_order, v_biz, v_method, v_total, v_tendered, v_change, v_ver, v_ref, v_uid, v_created_at);

  for r in (
    with base_deduct as (
      select ri.ingredient_id, ri.quantity * (line_el ->> 'qty')::int as q
      from jsonb_array_elements(v_lines) line_el
      join public.recipe_items ri on ri.product_id = (line_el ->> 'product_id')::uuid
      join public.ingredients ing on ing.id = ri.ingredient_id
      where nullif(line_el ->> 'sub_ing_id', '') is null
         or not ing.is_base_milk
    ),
    sub_deduct as (
      select (line_el ->> 'sub_ing_id')::uuid as ingredient_id,
             coalesce(
               nullif(line_el ->> 'sub_qty', '')::numeric,
               (select sum(ri.quantity) from public.recipe_items ri
                join public.ingredients ing on ing.id = ri.ingredient_id
                where ri.product_id = (line_el ->> 'product_id')::uuid and ing.is_base_milk),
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
    insert into public.inventory_movements(business_id, branch_id, ingredient_id, delta, reason, order_id, actor_id, created_at)
      values (v_biz, p_branch, r.ingredient_id, -r.q, 'sale', v_order, v_uid, v_created_at);
  end loop;

  if v_disc > 0 then
    insert into public.audit_logs(business_id, branch_id, actor_id, action, table_name, record_id, new_values)
      values (v_biz, p_branch, v_uid, 'order.discount', 'orders', v_order::text,
              jsonb_build_object('discount_bps', p_discount_bps, 'discount_amount', p_discount_amount, 'discount', v_disc));
  end if;

  return jsonb_build_object('order_id', v_order, 'receipt_no', v_receipt, 'subtotal', v_subtotal, 'discount', v_disc,
    'service_charge', v_svc, 'tax', v_tax, 'total', v_total, 'tendered', v_tendered, 'change', v_change, 'duplicate', false);
end $$;

revoke all on function public.create_order(uuid, uuid, jsonb, jsonb, integer, text, bigint, timestamptz, boolean) from public, anon;
grant execute on function public.create_order(uuid, uuid, jsonb, jsonb, integer, text, bigint, timestamptz, boolean) to authenticated;
