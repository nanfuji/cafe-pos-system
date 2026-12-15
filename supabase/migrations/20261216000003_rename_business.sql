-- Rename an existing business / cafe
create or replace function public.rename_business(
  p_business uuid,
  p_name text
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_old_name text;
  v_clean text := trim(coalesce(p_name, ''));
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if not private.has_permission(p_business, 'business.manage') then
    raise exception 'permission denied' using errcode = '42501';
  end if;
  if char_length(v_clean) not between 2 and 120 then
    raise exception 'business name must be 2 to 120 characters' using errcode = '22023';
  end if;

  select name into v_old_name from public.businesses where id = p_business and deleted_at is null for update;
  if not found then raise exception 'business not found' using errcode = 'P0002'; end if;

  update public.businesses
    set name = v_clean, updated_at = now()
    where id = p_business;

  insert into public.audit_logs(business_id, actor_id, action, table_name, record_id, old_values, new_values)
    values (p_business, v_uid, 'business.rename', 'businesses', p_business::text,
            jsonb_build_object('name', v_old_name),
            jsonb_build_object('name', v_clean));
end $$;
