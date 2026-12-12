-- QA_REPORT_009 fixes (BUG-001 & BUG-002):
-- Atomic save_product_with_options RPC so product + Serving + Add-ons save in one transaction.

create or replace function public.save_product_with_options(
  p_business uuid,
  p_product_id uuid default null,
  p_category_id uuid default null,
  p_name text default '',
  p_price bigint default 0,
  p_is_available boolean default true,
  p_has_hot_iced boolean default false,
  p_addons jsonb default '[]'::jsonb
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_pid uuid := p_product_id;
  v_serving_id uuid;
  v_addons_id uuid;
  v_addon jsonb;
  v_idx int := 0;
  v_keep_names text[] := '{}';
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.has_permission(p_business, 'products.manage') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if p_name is null or char_length(trim(p_name)) not between 1 and 120 then
    raise exception 'invalid product name' using errcode = '22023';
  end if;
  if p_price is null or p_price < 0 then
    raise exception 'invalid price' using errcode = '22023';
  end if;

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

  -- Add-ons (preserve existing choice IDs by name where possible)
  select id into v_addons_id from public.option_groups
    where product_id = v_pid and business_id = p_business and name = 'Add-ons' limit 1;

  if jsonb_typeof(p_addons) = 'array' and jsonb_array_length(p_addons) > 0 then
    if v_addons_id is null then
      insert into public.option_groups(business_id, product_id, name, is_required, is_multi, sort_order)
        values (p_business, v_pid, 'Add-ons', false, true, 2) returning id into v_addons_id;
    end if;

    for v_addon in select * from jsonb_array_elements(p_addons) loop
      v_idx := v_idx + 1;
      v_keep_names := array_append(v_keep_names, trim(v_addon ->> 'name'));
      update public.option_choices
        set price_delta = (v_addon ->> 'price_delta')::bigint, sort_order = v_idx, is_available = true
        where group_id = v_addons_id and business_id = p_business and name = trim(v_addon ->> 'name');
      if not found then
        insert into public.option_choices(business_id, group_id, name, price_delta, sort_order)
          values (p_business, v_addons_id, trim(v_addon ->> 'name'), (v_addon ->> 'price_delta')::bigint, v_idx);
      end if;
    end loop;

    delete from public.option_choices
      where group_id = v_addons_id and business_id = p_business and not (name = any(v_keep_names));
  elsif v_addons_id is not null then
    delete from public.option_groups where id = v_addons_id and business_id = p_business;
  end if;

  return v_pid;
end $$;
revoke all on function public.save_product_with_options(uuid, uuid, uuid, text, bigint, boolean, boolean, jsonb) from public, anon;
grant execute on function public.save_product_with_options(uuid, uuid, uuid, text, bigint, boolean, boolean, jsonb) to authenticated;
