-- Under "All" (p_shift_date is null), petty_cash and expected_cash_in_register reflect today's drawer only (non-cumulative)
create or replace function public.get_register_summary(
  p_branch uuid,
  p_start timestamp with time zone,
  p_end timestamp with time zone,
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

  select coalesce(sum(o.total), 0), count(*)::bigint
    into v_total_sales, v_order_count
    from public.orders o
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end;

  select coalesce(sum(p.amount) filter (where p.method = 'cash'), 0),
         coalesce(sum(p.amount) filter (where p.method in ('gcash', 'maya')), 0)
    into v_cash_sales, v_qr_sales
    from public.payments p
    join public.orders o on o.id = p.order_id
    where o.branch_id = p_branch and o.status = 'completed'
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

    select coalesce(sum(p.amount) filter (where p.method = 'cash'), 0)
      into v_today_cash
      from public.payments p
      join public.orders o on o.id = p.order_id
      where o.branch_id = p_branch and o.status = 'completed'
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
