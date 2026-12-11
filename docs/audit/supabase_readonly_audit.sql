-- READ-ONLY Supabase audit. Reads catalog metadata only (no row data, no secrets).
-- Run each block in the Supabase SQL Editor and share the results.

-- 1. Tables in public and RLS status
select c.relname as table, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by 1;

-- 2. Policies
select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies where schemaname in ('public','storage') order by tablename, policyname;

-- 3. Functions in public (security definer, search_path, grants)
select p.proname, p.prosecdef as security_definer, p.proconfig as config,
       has_function_privilege('anon', p.oid, 'execute') as anon_can_execute
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' order by 1;

-- 4. Table privileges granted to anon/authenticated
select table_name, grantee, string_agg(privilege_type, ',') as privileges
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon','authenticated')
group by 1,2 order by 1,2;

-- 5. Storage buckets
select id, name, public, file_size_limit, allowed_mime_types from storage.buckets;

-- 6. Extensions
select extname, extversion from pg_extension order by 1;

-- 7. Database size
select pg_size_pretty(pg_database_size(current_database())) as db_size;
