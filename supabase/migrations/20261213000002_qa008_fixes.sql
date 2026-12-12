-- QA_REPORT_008 fixes:
-- QA-008-01: Allow reusing an archived category's name via partial unique index.
-- QA-008-02: Sort sales_trend by actual date (not MM-DD string) across year boundaries.

alter table public.categories drop constraint if exists categories_business_id_name_key;
create unique index if not exists categories_active_name_uk
  on public.categories(business_id, name) where archived_at is null;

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
    'payment_breakdown', v_payments,
    'top_products', v_top,
    'sales_trend', v_trend,
    'low_stock_count', v_low_stock
  );
end $$;
revoke all on function public.get_dashboard_summary(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.get_dashboard_summary(uuid, timestamptz, timestamptz) to authenticated;
