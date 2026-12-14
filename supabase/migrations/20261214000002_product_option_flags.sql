-- Per-product option visibility flags for POS customization modal

alter table public.products
  add column if not exists allow_sweetness boolean not null default false,
  add column if not exists allow_substitute boolean not null default false,
  add column if not exists allow_addons boolean not null default false;

grant update (allow_sweetness, allow_substitute, allow_addons) on public.products to authenticated;

drop function if exists public.save_product_with_options(uuid, uuid, uuid, text, bigint, boolean, boolean, jsonb, bigint, jsonb, numeric);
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
  p_recipe jsonb default '[]'::jsonb,
  p_substitute_qty numeric default null,
  p_allow_sweetness boolean default false,
  p_allow_substitute boolean default false,
  p_allow_addons boolean default false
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
  if p_substitute_qty is not null and p_substitute_qty <= 0 then
    raise exception 'substitute quantity must be positive' using errcode = '22023';
  end if;

  if v_pid is null then
    insert into public.products(
      business_id, category_id, name, price, is_available, substitute_qty,
      allow_sweetness, allow_substitute, allow_addons
    )
    values (
      p_business, p_category_id, trim(p_name), p_price, p_is_available, p_substitute_qty,
      coalesce(p_allow_sweetness, false), coalesce(p_allow_substitute, false), coalesce(p_allow_addons, false)
    )
    returning id into v_pid;
  else
    update public.products
      set category_id = p_category_id,
          name = trim(p_name),
          price = p_price,
          is_available = p_is_available,
          substitute_qty = p_substitute_qty,
          allow_sweetness = coalesce(p_allow_sweetness, false),
          allow_substitute = coalesce(p_allow_substitute, false),
          allow_addons = coalesce(p_allow_addons, false)
      where id = v_pid and business_id = p_business and archived_at is null;
    if not found then raise exception 'product not found' using errcode = 'P0002'; end if;
  end if;

  insert into public.product_costs(product_id, business_id, cost)
    values (v_pid, p_business, p_cost)
    on conflict (product_id) do update set cost = excluded.cost;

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
