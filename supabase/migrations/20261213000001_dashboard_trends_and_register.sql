-- Dashboard daily sales trend + branch petty cash register tracking

create table public.petty_cash_entries (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  branch_id uuid not null,
  shift_date date not null,
  amount bigint not null check (amount >= 0),
  note text check (char_length(note) <= 200),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  unique (branch_id, shift_date),
  foreign key (branch_id, business_id) references public.branches(id, business_id) on delete cascade
);

alter table public.petty_cash_entries enable row level security;
create policy petty_cash_select on public.petty_cash_entries for select to authenticated
  using (private.is_member(business_id) and private.can_access_branch(business_id, branch_id));
revoke all on public.petty_cash_entries from anon;
revoke insert, update, delete on public.petty_cash_entries from authenticated;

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

  if not (private.has_permission(v_biz, 'payments.process') and private.can_access_branch(v_biz, p_branch)) then
    raise exception 'permission denied' using errcode = '42501';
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
revoke all on function public.set_petty_cash(uuid, date, bigint, text) from public, anon;
grant execute on function public.set_petty_cash(uuid, date, bigint, text) to authenticated;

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
  v_order_count bigint;
  v_petty bigint;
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

  select coalesce(sum(p.amount), 0) into v_cash_sales
    from public.payments p
    join public.orders o on o.id = p.order_id
    where o.branch_id = p_branch and o.status = 'completed' and p.method = 'cash'
      and o.created_at >= p_start and o.created_at < p_end
      and (o.cashier_id = v_uid or private.has_permission(v_biz, 'orders.manage') or private.has_permission(v_biz, 'reports.view'));

  select coalesce((select amount from public.petty_cash_entries where branch_id = p_branch and shift_date = p_shift_date), 0)
    into v_petty;

  return jsonb_build_object(
    'total_sales', v_total_sales,
    'cash_sales', v_cash_sales,
    'order_count', v_order_count,
    'petty_cash', v_petty,
    'expected_cash_in_register', v_petty + v_cash_sales
  );
end $$;
revoke all on function public.get_register_summary(uuid, timestamptz, timestamptz, date) from public, anon;
grant execute on function public.get_register_summary(uuid, timestamptz, timestamptz, date) to authenticated;

-- Enhance get_dashboard_summary with daily sales_trend for charts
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

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_trend
  from (
    select to_char(o.created_at at time zone coalesce(v_tz, 'Asia/Manila'), 'MM-DD') as day,
           count(*)::bigint as count,
           coalesce(sum(o.total), 0)::bigint as total
    from public.orders o
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end
    group by 1
    order by 1 asc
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
