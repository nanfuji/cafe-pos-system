-- Support offline clock-in / clock-out timestamp preservation
drop function if exists public.clock_in_shift(uuid, uuid);
create or replace function public.clock_in_shift(
  p_business uuid,
  p_branch uuid,
  p_at timestamptz default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_existing uuid;
  v_id uuid;
  v_at timestamptz := least(coalesce(p_at, now()), now() + interval '5 minutes');
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not exists (
    select 1 from public.business_members
    where business_id = p_business and user_id = v_uid and is_active
  ) then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select id into v_existing from public.employee_shifts
    where business_id = p_business and user_id = v_uid and clock_out_at is null
    order by clock_in_at desc limit 1;
  if found then
    return v_existing;
  end if;

  insert into public.employee_shifts(business_id, branch_id, user_id, clock_in_at)
    values (p_business, p_branch, v_uid, v_at)
    returning id into v_id;
  return v_id;
end $$;

drop function if exists public.clock_out_shift(uuid);
create or replace function public.clock_out_shift(
  p_business uuid,
  p_at timestamptz default null
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_at timestamptz := least(coalesce(p_at, now()), now() + interval '5 minutes');
begin
  if v_uid is null then return; end if;
  update public.employee_shifts
    set clock_out_at = v_at
    where business_id = p_business and user_id = v_uid and clock_out_at is null;
end $$;

revoke all on function public.clock_in_shift(uuid, uuid, timestamptz) from public, anon;
grant execute on function public.clock_in_shift(uuid, uuid, timestamptz) to authenticated;

revoke all on function public.clock_out_shift(uuid, timestamptz) from public, anon;
grant execute on function public.clock_out_shift(uuid, timestamptz) to authenticated;
