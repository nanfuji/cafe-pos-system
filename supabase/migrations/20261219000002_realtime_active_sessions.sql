-- Enable Supabase Realtime on user_active_sessions so displaced devices sign out immediately
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'user_active_sessions'
  ) then
    alter publication supabase_realtime add table public.user_active_sessions;
  end if;
end $$;
