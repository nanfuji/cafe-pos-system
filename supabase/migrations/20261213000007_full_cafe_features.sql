-- Full cafe features:
-- 1. Strict non-admin RBAC: remove orders.manage & inventory.manage from manager (owner/admin only).
--    Grant discounts.apply to cashier so cashiers can enter per-order PWD/sale discounts (audited).
-- 2. Ingredients: optional substitute_price (e.g. Oat Milk +50.00).
-- 3. Register expenses: shop expenses paid out of register cash.
-- 4. save_product_with_options: saves cost (product_costs) + recipe_items atomically.
-- 5. create_order: supports p_discount_amount (fixed centavos) + substitute_ingredient_id (live stock deduction + DB upcharge).
-- 6. get_register_summary & get_dashboard_summary: cash_sales, qr_sales, expenses, total_refunds, total_cost, profit.

delete from public.role_permissions rp
using public.roles r
where rp.role_id = r.id
  and r.business_id is null
  and r.key = 'manager'
  and rp.permission_code in ('orders.manage', 'inventory.manage');

insert into public.role_permissions(role_id, permission_code)
select r.id, 'discounts.apply'
from public.roles r
where r.business_id is null and r.key = 'cashier'
on conflict do nothing;

-- Ingredient substitute price (e.g. Oat Milk upcharge in centavos)
alter table public.ingredients
  add column if not exists substitute_price bigint check (substitute_price is null or substitute_price >= 0);
grant update (substitute_price) on public.ingredients to authenticated;

-- Register expenses
create table if not exists public.register_expenses (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  branch_id uuid not null,
  shift_date date not null,
  amount bigint not null check (amount > 0),
  description text not null check (char_length(trim(description)) between 1 and 200),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (branch_id, business_id) references public.branches(id, business_id) on delete cascade
);
create index if not exists register_expenses_branch_date_idx on public.register_expenses(branch_id, shift_date, created_at desc);
create index if not exists register_expenses_created_by_idx on public.register_expenses(created_by);

alter table public.register_expenses enable row level security;
create policy register_expenses_select on public.register_expenses for select to authenticated
  using (private.is_member(business_id) and private.can_access_branch(business_id, branch_id));
revoke all on public.register_expenses from anon;
revoke insert, update, delete on public.register_expenses from authenticated;

create or replace function public.add_register_expense(
  p_branch uuid,
  p_shift_date date,
  p_amount bigint,
  p_description text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid;
  v_id uuid;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select b.business_id into v_biz from public.branches b
    join public.businesses biz on biz.id = b.business_id and biz.deleted_at is null
    where b.id = p_branch and b.is_active;
  if v_biz is null then raise exception 'branch not found' using errcode = 'P0002'; end if;

  if not (private.has_permission(v_biz, 'payments.process') and private.can_access_branch(v_biz, p_branch)) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'expense amount must be positive' using errcode = '22023';
  end if;
  if p_description is null or char_length(trim(p_description)) not between 1 and 200 then
    raise exception 'expense description required' using errcode = '22023';
  end if;

  insert into public.register_expenses(business_id, branch_id, shift_date, amount, description, created_by)
    values (v_biz, p_branch, p_shift_date, p_amount, trim(p_description), v_uid)
    returning id into v_id;

  insert into public.audit_logs(business_id, branch_id, actor_id, action, table_name, record_id, new_values)
    values (v_biz, p_branch, v_uid, 'register.expense', 'register_expenses', v_id::text,
            jsonb_build_object('amount', p_amount, 'description', trim(p_description), 'shift_date', p_shift_date));

  return v_id;
end $$;
revoke all on function public.add_register_expense(uuid, date, bigint, text) from public, anon;
grant execute on function public.add_register_expense(uuid, date, bigint, text) to authenticated;

-- Restrict set_petty_cash to owner/admin (employees.manage)
create or replace function public.set_petty_cash(
  p_branch uuid,
  p_shift_date date,
  p_amount bigint,
  p_note text default null
)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select b.business_id into v_biz from public.branches b
    join public.businesses biz on biz.id = b.business_id and biz.deleted_at is null
    where b.id = p_branch and b.is_active;
  if v_biz is null then raise exception 'branch not found' using errcode = 'P0002'; end if;

  if not (private.has_permission(v_biz, 'employees.manage') and private.can_access_branch(v_biz, p_branch)) then
    raise exception 'permission denied: admin or owner required' using errcode = '42501';
  end if;
  if p_amount is null or p_amount < 0 then
    raise exception 'petty cash must be non-negative' using errcode = '22023';
  end if;

  insert into public.petty_cash_entries(business_id, branch_id, shift_date, amount, note, updated_by)
    values (v_biz, p_branch, p_shift_date, p_amount, nullif(trim(p_note), ''), v_uid)
    on conflict (branch_id, shift_date) do update
      set amount = excluded.amount, note = excluded.note, updated_by = v_uid, updated_at = now();

  insert into public.audit_logs(business_id, branch_id, actor_id, action, table_name, record_id, new_values)
    values (v_biz, p_branch, v_uid, 'register.petty_cash', 'petty_cash_entries', p_shift_date::text,
            jsonb_build_object('amount', p_amount, 'note', nullif(trim(p_note), '')));

  return p_amount;
end $$;

-- Update save_product_with_options to save cost + recipe_items atomically
create or replace function public.save_product_with_options(
  p_business uuid,
  p_product_id uuid default null,
  p_category_id uuid default null,
  p_name text default '',
  p_price bigint default 0,
  p_is_available boolean default true,
  p_has_hot_iced boolean default false,
  p_addons jsonb default '[]'::jsonb,
  p_cost bigint default 0,
  p_recipe jsonb default '[]'::jsonb
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_pid uuid := p_product_id;
  v_serving_id uuid;
  v_rec jsonb;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.has_permission(p_business, 'products.manage') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if p_category_id is null then raise exception 'category is required' using errcode = '22023'; end if;
  if p_name is null or char_length(trim(p_name)) not between 1 and 120 then
    raise exception 'invalid product name' using errcode = '22023';
  end if;
  if p_price is null or p_price < 0 then raise exception 'invalid price' using errcode = '22023'; end if;
  if p_cost is null or p_cost < 0 then raise exception 'invalid cost' using errcode = '22023'; end if;

  if v_pid is null then
    insert into public.products(business_id, category_id, name, price, is_available)
      values (p_business, p_category_id, trim(p_name), p_price, p_is_available)
      returning id into v_pid;
  else
    update public.products
      set category_id = p_category_id, name = trim(p_name), price = p_price, is_available = p_is_available
      where id = v_pid and business_id = p_business and archived_at is null;
    if not found then raise exception 'product not found' using errcode = 'P0002'; end if;
  end if;

  insert into public.product_costs(product_id, business_id, cost)
    values (v_pid, p_business, p_cost)
    on conflict (product_id) do update set cost = excluded.cost;

  -- Serving (Hot / Iced)
  select id into v_serving_id from public.option_groups
    where product_id = v_pid and business_id = p_business and name = 'Serving' limit 1;
  if p_has_hot_iced and v_serving_id is null then
    insert into public.option_groups(business_id, product_id, name, is_required, is_multi, sort_order)
      values (p_business, v_pid, 'Serving', true, false, 1) returning id into v_serving_id;
    insert into public.option_choices(business_id, group_id, name, price_delta, sort_order) values
      (p_business, v_serving_id, 'Hot', 0, 1),
      (p_business, v_serving_id, 'Iced', 0, 2);
  elsif not p_has_hot_iced and v_serving_id is not null then
    delete from public.option_groups where id = v_serving_id and business_id = p_business;
  end if;

  -- Recipe composition
  delete from public.recipe_items where product_id = v_pid and business_id = p_business;
  if jsonb_typeof(p_recipe) = 'array' then
    for v_rec in select * from jsonb_array_elements(p_recipe) loop
      if not exists (select 1 from public.ingredients i where i.id = (v_rec ->> 'ingredient_id')::uuid and i.business_id = p_business and i.archived_at is null) then
        raise exception 'invalid recipe ingredient' using errcode = '22023';
      end if;
      insert into public.recipe_items(product_id, ingredient_id, business_id, quantity)
        values (v_pid, (v_rec ->> 'ingredient_id')::uuid, p_business, (v_rec ->> 'quantity')::numeric(14,3));
    end loop;
  end if;

  return v_pid;
end $$;
revoke all on function public.save_product_with_options(uuid, uuid, uuid, text, bigint, boolean, boolean, jsonb, bigint, jsonb) from public, anon;
grant execute on function public.save_product_with_options(uuid, uuid, uuid, text, bigint, boolean, boolean, jsonb, bigint, jsonb) to authenticated;

-- Update create_order to support fixed p_discount_amount and optional substitute_ingredient_id per item
create or replace function public.create_order(
  p_branch uuid,
  p_idempotency_key uuid,
  p_items jsonb,
  p_payment jsonb,
  p_discount_bps int default 0,
  p_notes text default null,
  p_discount_amount bigint default 0
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid; v_set jsonb; v_tax_bps int; v_tax_incl boolean; v_svc_bps int;
  v_ex public.orders; v_ex_pay public.payments; v_order uuid := gen_random_uuid();
  v_item jsonb; v_prod public.products; v_qty int; v_ids uuid[]; v_nids int; v_nvalid int;
  v_delta bigint; v_sub_ing_id uuid; v_sub_ing public.ingredients;
  v_unit bigint; v_line bigint; v_opts jsonb; v_lines jsonb := '[]'::jsonb;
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

    -- Optional milk/ingredient substitute (priced from DB ingredients.substitute_price)
    v_sub_ing_id := nullif(v_item ->> 'substitute_ingredient_id', '')::uuid;
    if v_sub_ing_id is not null then
      select * into v_sub_ing from public.ingredients
        where id = v_sub_ing_id and business_id = v_biz and archived_at is null and substitute_price is not null;
      if not found then raise exception 'invalid substitute ingredient' using errcode = '22023'; end if;
      v_delta := v_delta + v_sub_ing.substitute_price;
      v_opts := v_opts || jsonb_build_object('group', 'Substitute', 'name', 'Sub ' || v_sub_ing.name, 'price_delta', v_sub_ing.substitute_price);
    end if;

    v_unit := v_prod.price + v_delta;
    v_line := v_unit * v_qty;
    v_subtotal := v_subtotal + v_line;
    v_lines := v_lines || jsonb_build_object('product_id', v_prod.id, 'name', v_prod.name, 'unit', v_unit,
      'qty', v_qty, 'opts', v_opts, 'note', left(v_item ->> 'note', 200), 'line', v_line, 'sub_ing_id', v_sub_ing_id);
  end loop;

  if p_discount_bps is null or p_discount_bps not between 0 and 10000 then raise exception 'invalid discount' using errcode = '22023'; end if;
  if p_discount_amount is null or p_discount_amount < 0 then raise exception 'invalid discount amount' using errcode = '22023'; end if;
  if p_discount_bps > 0 or p_discount_amount > 0 then
    if not private.has_permission(v_biz, 'discounts.apply') then raise exception 'permission denied' using errcode = '42501'; end if;
    if p_discount_amount > 0 then
      v_disc := least(p_discount_amount, v_subtotal);
    else
      v_disc := (v_subtotal * p_discount_bps * 2 + 10000) / 20000;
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

  insert into public.orders(id, business_id, branch_id, idempotency_key, receipt_no, subtotal, discount, service_charge, tax, total, cashier_id, notes)
    values (v_order, v_biz, p_branch, p_idempotency_key, v_receipt, v_subtotal, v_disc, v_svc, v_tax, v_total, v_uid, p_notes);

  for l in select * from jsonb_array_elements(v_lines) loop
    insert into public.order_items(order_id, business_id, product_id, product_name, unit_price, quantity, options, note, line_total)
      values (v_order, v_biz, (l ->> 'product_id')::uuid, l ->> 'name', (l ->> 'unit')::bigint, (l ->> 'qty')::int,
              l -> 'opts', l ->> 'note', (l ->> 'line')::bigint);
  end loop;

  insert into public.payments(order_id, business_id, method, amount, tendered, change_given, verification, reference, created_by)
    values (v_order, v_biz, v_method, v_total, v_tendered, v_change, v_ver, v_ref, v_uid);

  -- Recipe + substitute ingredient deductions aggregated per ingredient
  for r in (
    with base_deduct as (
      select ri.ingredient_id, ri.quantity * (l ->> 'qty')::int as q
      from jsonb_array_elements(v_lines) l
      join public.recipe_items ri on ri.product_id = (l ->> 'product_id')::uuid
      join public.ingredients ing on ing.id = ri.ingredient_id
      where nullif(l ->> 'sub_ing_id', '') is null
         or lower(ing.name) not like '%milk%'
    ),
    sub_deduct as (
      select (l ->> 'sub_ing_id')::uuid as ingredient_id,
             coalesce(
               (select sum(ri.quantity) from public.recipe_items ri
                join public.ingredients ing on ing.id = ri.ingredient_id
                where ri.product_id = (l ->> 'product_id')::uuid and lower(ing.name) like '%milk%'),
               180
             ) * (l ->> 'qty')::int as q
      from jsonb_array_elements(v_lines) l
      where nullif(l ->> 'sub_ing_id', '') is not null
    ),
    all_deduct as (
      select ingredient_id, q from base_deduct
      union all
      select ingredient_id, q from sub_deduct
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
revoke all on function public.create_order(uuid, uuid, jsonb, jsonb, int, text, bigint) from public, anon;
grant execute on function public.create_order(uuid, uuid, jsonb, jsonb, int, text, bigint) to authenticated;

-- Update get_register_summary to include qr_sales and total_expenses
create or replace function public.get_register_summary(
  p_branch uuid,
  p_start timestamptz,
  p_end timestamptz,
  p_shift_date date
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid;
  v_total_sales bigint;
  v_cash_sales bigint;
  v_qr_sales bigint;
  v_order_count bigint;
  v_petty bigint;
  v_expenses bigint;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select b.business_id into v_biz from public.branches b
    join public.businesses biz on biz.id = b.business_id and biz.deleted_at is null
    where b.id = p_branch;
  if v_biz is null then raise exception 'branch not found' using errcode = 'P0002'; end if;
  if not (private.is_member(v_biz) and private.can_access_branch(v_biz, p_branch)) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select coalesce(sum(o.total), 0), count(*)::bigint
    into v_total_sales, v_order_count
    from public.orders o
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end
      and (o.cashier_id = v_uid or private.has_permission(v_biz, 'orders.manage') or private.has_permission(v_biz, 'reports.view'));

  select coalesce(sum(p.amount) filter (where p.method = 'cash'), 0),
         coalesce(sum(p.amount) filter (where p.method in ('gcash', 'maya')), 0)
    into v_cash_sales, v_qr_sales
    from public.payments p
    join public.orders o on o.id = p.order_id
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end
      and (o.cashier_id = v_uid or private.has_permission(v_biz, 'orders.manage') or private.has_permission(v_biz, 'reports.view'));

  select coalesce((select amount from public.petty_cash_entries where branch_id = p_branch and shift_date = p_shift_date), 0)
    into v_petty;

  select coalesce(sum(amount), 0) into v_expenses
    from public.register_expenses
    where branch_id = p_branch and shift_date = p_shift_date;

  return jsonb_build_object(
    'total_sales', v_total_sales,
    'cash_sales', v_cash_sales,
    'qr_sales', v_qr_sales,
    'order_count', v_order_count,
    'petty_cash', v_petty,
    'total_expenses', v_expenses,
    'expected_cash_in_register', v_petty + v_cash_sales - v_expenses
  );
end $$;

-- Update get_dashboard_summary to include cash_sales, qr_sales, total_cost, gross_profit, total_refunds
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

  select coalesce(sum(o.total), 0), count(*)::bigint
    into v_sales, v_count
    from public.orders o
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end;

  v_avg := case when v_count > 0 then v_sales / v_count else 0 end;

  select coalesce(sum(coalesce(pc.cost, 0) * oi.quantity), 0) into v_cost
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    left join public.product_costs pc on pc.product_id = oi.product_id
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end;

  select coalesce(sum(o.total), 0) into v_refunds
    from public.orders o
    where o.branch_id = p_branch and o.status in ('refunded', 'cancelled')
      and o.created_at >= p_start and o.created_at < p_end;

  select coalesce(sum(p.amount) filter (where p.method = 'cash'), 0),
         coalesce(sum(p.amount) filter (where p.method in ('gcash', 'maya')), 0)
    into v_cash_sales, v_qr_sales
    from public.payments p
    join public.orders o on o.id = p.order_id
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end;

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

  select coalesce(jsonb_agg(jsonb_build_object('day', to_char(t.d, 'MM-DD'), 'count', t.count, 'total', t.total) order by t.d asc), '[]'::jsonb)
    into v_trend
  from (
    select (o.created_at at time zone coalesce(v_tz, 'Asia/Manila'))::date as d,
           count(*)::bigint as count,
           coalesce(sum(o.total), 0)::bigint as total
    from public.orders o
    where o.branch_id = p_branch and o.status = 'completed'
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
