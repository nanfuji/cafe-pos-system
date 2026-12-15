-- Block second device sign-in while another device holds the active session
drop function if exists public.claim_active_session(uuid);

create or replace function public.claim_active_session(p_session_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_current uuid;
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;

  select session_token into v_current
    from public.user_active_sessions
    where user_id = v_uid
    for update;

  if not found then
    insert into public.user_active_sessions(user_id, session_token, updated_at)
      values (v_uid, p_session_token, now());
    return true;
  end if;

  if v_current = p_session_token then
    update public.user_active_sessions set updated_at = now() where user_id = v_uid;
    return true;
  end if;

  return false;
end $$;
