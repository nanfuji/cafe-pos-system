-- Catalog, inventory, sales. Money is integer centavos (bigint). Orders/payments/stock are written ONLY via create_order.
alter table public.branches add constraint branches_id_business_uk unique (id, business_id);

-- ------------------------------------------------------------ catalog
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  sort_order int not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, business_id), unique (business_id, name)
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  category_id uuid,
  name text not null check (char_length(name) between 1 and 120),
  price bigint not null check (price >= 0),
  image_path text,
  is_available boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, business_id),
  foreign key (category_id, business_id) references public.categories(id, business_id)
);
create index products_business_idx on public.products(business_id, archived_at);
create index products_category_idx on public.products(category_id);

create table public.product_costs (
  product_id uuid primary key,
  business_id uuid not null,
  cost bigint not null check (cost >= 0),
  foreign key (product_id, business_id) references public.products(id, business_id) on delete cascade
);

create table public.option_groups (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  product_id uuid not null,
  name text not null check (char_length(name) between 1 and 60),  -- Size, Sugar, Ice, Add-ons
  is_required boolean not null default false,
  is_multi boolean not null default false,
  sort_order int not null default 0,
  unique (id, business_id),
  foreign key (product_id, business_id) references public.products(id, business_id) on delete cascade
);
create index option_groups_product_idx on public.option_groups(product_id);

create table public.option_choices (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  group_id uuid not null,
  name text not null check (char_length(name) between 1 and 60),
  price_delta bigint not null default 0 check (price_delta >= 0),
  is_available boolean not null default true,
  sort_order int not null default 0,
  foreign key (group_id, business_id) references public.option_groups(id, business_id) on delete cascade
);
create index option_choices_group_idx on public.option_choices(group_id);

-- ------------------------------------------------------------ inventory
create table public.ingredients (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  unit text not null check (unit in ('ml','g','pc','shot')),
  low_stock_threshold numeric(14,3) not null default 0 check (low_stock_threshold >= 0),
  archived_at timestamptz,
  unique (id, business_id), unique (business_id, name)
);

create table public.recipe_items (
  product_id uuid not null,
  ingredient_id uuid not null,
  business_id uuid not null,
  quantity numeric(14,3) not null check (quantity > 0),
  primary key (product_id, ingredient_id),
  foreign key (product_id, business_id) references public.products(id, business_id) on delete cascade,
  foreign key (ingredient_id, business_id) references public.ingredients(id, business_id)
);
create index recipe_items_ingredient_idx on public.recipe_items(ingredient_id);

create table public.stock_levels (
  branch_id uuid not null,
  ingredient_id uuid not null,
  business_id uuid not null,
  quantity numeric(14,3) not null default 0,   -- may go negative on oversell; flagged for review
  updated_at timestamptz not null default now(),
  primary key (branch_id, ingredient_id),
  foreign key (branch_id, business_id) references public.branches(id, business_id) on delete cascade,
  foreign key (ingredient_id, business_id) references public.ingredients(id, business_id)
);
create index stock_levels_ingredient_idx on public.stock_levels(ingredient_id);

-- ------------------------------------------------------------ sales
create table public.receipt_counters (
  branch_id uuid primary key references public.branches(id) on delete cascade,
  last_no bigint not null default 0
);

create table public.orders (
  id uuid primary key,
  business_id uuid not null,
  branch_id uuid not null,
  idempotency_key uuid not null,
  receipt_no bigint not null,
  status text not null default 'completed' check (status in ('completed','cancelled','refunded')),
  subtotal bigint not null check (subtotal >= 0),
  discount bigint not null check (discount >= 0),
  service_charge bigint not null check (service_charge >= 0),
  tax bigint not null check (tax >= 0),
  total bigint not null check (total >= 0),
  cashier_id uuid not null references auth.users(id),
  notes text check (char_length(notes) <= 500),
  created_at timestamptz not null default now(),
  unique (id, business_id),
  unique (business_id, idempotency_key),
  unique (branch_id, receipt_no),
  foreign key (branch_id, business_id) references public.branches(id, business_id)
);
create index orders_business_created_idx on public.orders(business_id, created_at desc);
create index orders_branch_idx on public.orders(branch_id, created_at desc);
create index orders_cashier_idx on public.orders(cashier_id);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  business_id uuid not null,
  product_id uuid not null,
  product_name text not null,            -- snapshots: archived/changed products stay readable
  unit_price bigint not null check (unit_price >= 0),
  quantity int not null check (quantity > 0),
  options jsonb not null default '[]'::jsonb,
  note text check (char_length(note) <= 200),
  line_total bigint not null check (line_total >= 0),
  foreign key (order_id, business_id) references public.orders(id, business_id) on delete cascade,
  foreign key (product_id, business_id) references public.products(id, business_id)
);
create index order_items_order_idx on public.order_items(order_id);
create index order_items_product_idx on public.order_items(product_id);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  business_id uuid not null,
  method text not null check (method in ('cash','gcash','maya','card_external')),
  amount bigint not null check (amount >= 0),
  tendered bigint not null check (tendered >= 0),
  change_given bigint not null check (change_given >= 0),
  verification text not null check (verification in ('cash','manual')),
  reference text check (char_length(reference) between 1 and 64),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (order_id, business_id) references public.orders(id, business_id) on delete cascade
);
create index payments_order_idx on public.payments(order_id);
create unique index payments_reference_uk on public.payments(business_id, method, reference) where reference is not null;

create table public.inventory_movements (
  id bigint generated always as identity primary key,
  business_id uuid not null,
  branch_id uuid not null,
  ingredient_id uuid not null,
  delta numeric(14,3) not null,
  reason text not null check (reason in ('sale','adjustment','restock','waste','refund')),
  order_id uuid,
  actor_id uuid,
  created_at timestamptz not null default now(),
  foreign key (branch_id, business_id) references public.branches(id, business_id),
  foreign key (ingredient_id, business_id) references public.ingredients(id, business_id)
);
create unique index inventory_sale_once_uk on public.inventory_movements(order_id, ingredient_id) where reason = 'sale';
create index inventory_movements_ing_idx on public.inventory_movements(ingredient_id, created_at desc);
create index inventory_movements_branch_idx on public.inventory_movements(branch_id);
create index inventory_movements_business_idx on public.inventory_movements(business_id, created_at desc);

-- ------------------------------------------------------------ permissions
insert into public.permissions(code, description) values ('discounts.apply','Apply order discounts');
insert into public.role_permissions(role_id, permission_code)
select r.id, 'discounts.apply' from public.roles r where r.business_id is null and r.key in ('owner','admin','manager');

-- ------------------------------------------------------------ audit: product price changes
create function private.audit_product_price() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.price is distinct from old.price then
    insert into public.audit_logs(business_id, actor_id, action, table_name, record_id, old_values, new_values)
    values (new.business_id, (select auth.uid()), 'product.price_change', 'products', new.id::text,
            jsonb_build_object('price', old.price), jsonb_build_object('price', new.price));
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger products_audit_price before update on public.products
  for each row execute function private.audit_product_price();

-- ------------------------------------------------------------ RLS
alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.product_costs enable row level security;
alter table public.option_groups enable row level security;
alter table public.option_choices enable row level security;
alter table public.ingredients enable row level security;
alter table public.recipe_items enable row level security;
alter table public.stock_levels enable row level security;
alter table public.receipt_counters enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.payments enable row level security;
alter table public.inventory_movements enable row level security;

-- catalog: members read; products.manage writes (no deletes: archive instead)
create policy categories_select on public.categories for select to authenticated using (private.is_member(business_id));
create policy categories_write on public.categories for insert to authenticated with check (private.has_permission(business_id, 'products.manage'));
create policy categories_update on public.categories for update to authenticated
  using (private.has_permission(business_id, 'products.manage')) with check (private.has_permission(business_id, 'products.manage'));
create policy products_select on public.products for select to authenticated using (private.is_member(business_id));
create policy products_insert on public.products for insert to authenticated with check (private.has_permission(business_id, 'products.manage'));
create policy products_update on public.products for update to authenticated
  using (private.has_permission(business_id, 'products.manage')) with check (private.has_permission(business_id, 'products.manage'));
create policy product_costs_select on public.product_costs for select to authenticated using (private.has_permission(business_id, 'reports.view'));
create policy product_costs_insert on public.product_costs for insert to authenticated with check (private.has_permission(business_id, 'products.manage'));
create policy product_costs_update on public.product_costs for update to authenticated
  using (private.has_permission(business_id, 'products.manage')) with check (private.has_permission(business_id, 'products.manage'));
create policy option_groups_select on public.option_groups for select to authenticated using (private.is_member(business_id));
create policy option_groups_insert on public.option_groups for insert to authenticated with check (private.has_permission(business_id, 'products.manage'));
create policy option_groups_update on public.option_groups for update to authenticated
  using (private.has_permission(business_id, 'products.manage')) with check (private.has_permission(business_id, 'products.manage'));
create policy option_groups_delete on public.option_groups for delete to authenticated using (private.has_permission(business_id, 'products.manage'));
create policy option_choices_select on public.option_choices for select to authenticated using (private.is_member(business_id));
create policy option_choices_insert on public.option_choices for insert to authenticated with check (private.has_permission(business_id, 'products.manage'));
create policy option_choices_update on public.option_choices for update to authenticated
  using (private.has_permission(business_id, 'products.manage')) with check (private.has_permission(business_id, 'products.manage'));
create policy option_choices_delete on public.option_choices for delete to authenticated using (private.has_permission(business_id, 'products.manage'));

-- inventory
create policy ingredients_select on public.ingredients for select to authenticated using (private.is_member(business_id));
create policy ingredients_insert on public.ingredients for insert to authenticated with check (private.has_permission(business_id, 'inventory.manage'));
create policy ingredients_update on public.ingredients for update to authenticated
  using (private.has_permission(business_id, 'inventory.manage')) with check (private.has_permission(business_id, 'inventory.manage'));
create policy recipe_items_select on public.recipe_items for select to authenticated using (private.has_permission(business_id, 'inventory.manage'));
create policy recipe_items_insert on public.recipe_items for insert to authenticated with check (private.has_permission(business_id, 'inventory.manage'));
create policy recipe_items_update on public.recipe_items for update to authenticated
  using (private.has_permission(business_id, 'inventory.manage')) with check (private.has_permission(business_id, 'inventory.manage'));
create policy recipe_items_delete on public.recipe_items for delete to authenticated using (private.has_permission(business_id, 'inventory.manage'));
create policy stock_levels_select on public.stock_levels for select to authenticated
  using (private.has_permission(business_id, 'inventory.manage') and private.can_access_branch(business_id, branch_id));
create policy inventory_movements_select on public.inventory_movements for select to authenticated
  using (private.has_permission(business_id, 'inventory.manage') and private.can_access_branch(business_id, branch_id));

-- sales: read only; own orders for cashiers, all for report/order managers
create policy orders_select on public.orders for select to authenticated
  using (private.can_access_branch(business_id, branch_id)
         and (cashier_id = (select auth.uid()) or private.has_permission(business_id, 'orders.manage') or private.has_permission(business_id, 'reports.view')));
create policy order_items_select on public.order_items for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_id));
create policy payments_select on public.payments for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_id));
-- receipt_counters: no policies (definer function only)

-- grants: strip anon; lock RPC-only tables; no deletes on history-bearing tables
revoke all on all tables in schema public from anon;
revoke insert, update, delete on public.stock_levels, public.inventory_movements, public.receipt_counters,
  public.orders, public.order_items, public.payments from authenticated;
revoke delete on public.products, public.categories, public.ingredients, public.product_costs from authenticated;
revoke all on public.receipt_counters from authenticated;
-- tenant keys are immutable from the client: explicit column-level UPDATE grants only
revoke update on public.categories, public.products, public.ingredients, public.product_costs,
  public.option_groups, public.option_choices, public.recipe_items from authenticated;
grant update (name, sort_order, archived_at) on public.categories to authenticated;
grant update (category_id, name, price, image_path, is_available, archived_at) on public.products to authenticated;
grant update (name, unit, low_stock_threshold, archived_at) on public.ingredients to authenticated;
grant update (cost) on public.product_costs to authenticated;
grant update (name, is_required, is_multi, sort_order) on public.option_groups to authenticated;
grant update (name, price_delta, is_available, sort_order) on public.option_choices to authenticated;
grant update (quantity) on public.recipe_items to authenticated;

-- ------------------------------------------------------------ create_order
create function public.create_order(
  p_branch uuid, p_idempotency_key uuid, p_items jsonb, p_payment jsonb,
  p_discount_bps int default 0, p_notes text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid; v_set jsonb; v_tax_bps int; v_tax_incl boolean; v_svc_bps int;
  v_ex public.orders; v_order uuid := gen_random_uuid();
  v_item jsonb; v_prod public.products; v_qty int; v_ids uuid[]; v_nids int; v_nvalid int;
  v_delta bigint; v_unit bigint; v_line bigint; v_opts jsonb; v_lines jsonb := '[]'::jsonb;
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

  -- idempotency: serialize on the key, replay the original result on retry
  perform pg_advisory_xact_lock(hashtextextended(v_biz::text || p_idempotency_key::text, 0));
  select * into v_ex from public.orders where business_id = v_biz and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('order_id', v_ex.id, 'receipt_no', v_ex.receipt_no, 'subtotal', v_ex.subtotal,
      'discount', v_ex.discount, 'service_charge', v_ex.service_charge, 'tax', v_ex.tax, 'total', v_ex.total, 'duplicate', true);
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

  -- price every line from DB values only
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

    v_unit := v_prod.price + v_delta;
    v_line := v_unit * v_qty;
    v_subtotal := v_subtotal + v_line;
    v_lines := v_lines || jsonb_build_object('product_id', v_prod.id, 'name', v_prod.name, 'unit', v_unit,
      'qty', v_qty, 'opts', v_opts, 'note', left(v_item ->> 'note', 200), 'line', v_line);
  end loop;

  -- discount (permission-gated, audited)
  if p_discount_bps is null or p_discount_bps not between 0 and 10000 then raise exception 'invalid discount' using errcode = '22023'; end if;
  if p_discount_bps > 0 then
    if not private.has_permission(v_biz, 'discounts.apply') then raise exception 'permission denied' using errcode = '42501'; end if;
    v_disc := (v_subtotal * p_discount_bps * 2 + 10000) / 20000;
  end if;

  -- totals (same rounding as src/domain/pricing.ts: half up, integer math)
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

  -- payment (server-validated; electronic tenders are manual-verified and flagged as such)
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

  -- recipe-based stock deduction (atomic; one 'sale' movement per ingredient per order)
  for r in select ri.ingredient_id, sum(ri.quantity * oi.quantity) q
           from public.order_items oi join public.recipe_items ri on ri.product_id = oi.product_id
           where oi.order_id = v_order group by ri.ingredient_id loop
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
              jsonb_build_object('discount_bps', p_discount_bps, 'discount', v_disc));
  end if;

  return jsonb_build_object('order_id', v_order, 'receipt_no', v_receipt, 'subtotal', v_subtotal, 'discount', v_disc,
    'service_charge', v_svc, 'tax', v_tax, 'total', v_total, 'tendered', v_tendered, 'change', v_change, 'duplicate', false);
end $$;
revoke all on function public.create_order(uuid, uuid, jsonb, jsonb, int, text) from public, anon;
grant execute on function public.create_order(uuid, uuid, jsonb, jsonb, int, text) to authenticated;
