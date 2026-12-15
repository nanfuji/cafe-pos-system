-- Enforce single active session per account across devices
create table if not exists public.user_active_sessions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  session_token uuid not null,
  updated_at timestamptz not null default now()
);

alter table public.user_active_sessions enable row level security;

drop policy if exists "user_active_sessions_select_own" on public.user_active_sessions;
create policy "user_active_sessions_select_own" on public.user_active_sessions
  for select to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.claim_active_session(p_session_token uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  insert into public.user_active_sessions(user_id, session_token, updated_at)
    values (v_uid, p_session_token, now())
    on conflict (user_id) do update
      set session_token = excluded.session_token, updated_at = now();
end $$;

create or replace function public.verify_active_session(p_session_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_current uuid;
begin
  if v_uid is null then return false; end if;
  select session_token into v_current
    from public.user_active_sessions
    where user_id = v_uid;

  if not found then
    insert into public.user_active_sessions(user_id, session_token, updated_at)
      values (v_uid, p_session_token, now())
      on conflict (user_id) do nothing;
    return true;
  end if;

  return v_current = p_session_token;
end $$;

create or replace function public.release_active_session(p_session_token uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then return; end if;
  delete from public.user_active_sessions
    where user_id = v_uid and session_token = p_session_token;
end $$;
