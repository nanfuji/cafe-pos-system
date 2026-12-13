-- Fix staff permissions, branch order/register visibility, and read-only inventory visibility for non-admin accounts.

-- 1. Grant staff basic POS shift permissions (orders.create, payments.process, discounts.apply)
insert into public.role_permissions(role_id, permission_code)
select r.id, p.code
from public.roles r
join public.permissions p on p.code in ('orders.create', 'payments.process', 'discounts.apply')
where r.business_id is null and r.key = 'staff'
on conflict do nothing;

-- 2. Allow branch members to view branch orders (read-only) so staff see today's branch tally & orders
drop policy if exists orders_select on public.orders;
create policy orders_select on public.orders for select to authenticated
  using (private.can_access_branch(business_id, branch_id));

-- 3. Allow branch members to view stock_levels and inventory_movements (read-only; writes stay inventory.manage)
drop policy if exists stock_levels_select on public.stock_levels;
create policy stock_levels_select on public.stock_levels for select to authenticated
  using (private.can_access_branch(business_id, branch_id));

drop policy if exists inventory_movements_select on public.inventory_movements;
create policy inventory_movements_select on public.inventory_movements for select to authenticated
  using (private.can_access_branch(business_id, branch_id));

-- 4. Update get_register_summary so branch staff see total branch sales/cash/QR for the shift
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
      and o.created_at >= p_start and o.created_at < p_end;

  select coalesce(sum(p.amount) filter (where p.method = 'cash'), 0),
         coalesce(sum(p.amount) filter (where p.method in ('gcash', 'maya')), 0)
    into v_cash_sales, v_qr_sales
    from public.payments p
    join public.orders o on o.id = p.order_id
    where o.branch_id = p_branch and o.status = 'completed'
      and o.created_at >= p_start and o.created_at < p_end;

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
