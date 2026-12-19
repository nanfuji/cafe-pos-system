-- Switch single active session to last-login-wins:
-- Signing in on a new device overwrites user_active_sessions.session_token,
-- allowing the new device to sign in immediately while the previous device is
-- automatically signed out on its next verify_active_session check.
create or replace function public.claim_active_session(p_session_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;

  insert into public.user_active_sessions(user_id, session_token, updated_at)
    values (v_uid, p_session_token, now())
    on conflict (user_id) do update
      set session_token = excluded.session_token, updated_at = now();

  return true;
end $$;

revoke all on function public.claim_active_session(uuid) from public, anon;
grant execute on function public.claim_active_session(uuid) to authenticated;
