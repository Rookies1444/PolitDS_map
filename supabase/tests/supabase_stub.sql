-- The parts of Supabase that our SQL relies on, so that it can be tested on a plain PostgreSQL.
do $$ begin
  create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin
  create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin
  create role service_role nologin bypassrls; exception when duplicate_object then null; end $$;
create schema auth; create schema storage; create schema extensions;
create extension pgcrypto with schema extensions;
grant usage on schema auth, storage, extensions to anon, authenticated, service_role;
create table auth.users (id uuid primary key default gen_random_uuid(), raw_user_meta_data jsonb, last_sign_in_at timestamptz);
create table auth.identities (provider_id text not null, user_id uuid not null references auth.users(id), identity_data jsonb not null,
  provider text not null, unique (provider_id, provider));
create function auth.jwt() returns jsonb language sql stable as
  $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id bigserial primary key, bucket_id text, name text);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated;
grant usage on all sequences in schema storage to authenticated;
create publication supabase_realtime;

-- Test helper: sign in as a person. meta is what the browser may change by itself (user_metadata).
create function public.test_login(uid uuid, meta jsonb default '{}') returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', uid, 'role', 'authenticated', 'user_metadata', meta)::text, false) $$;
insert into auth.users (id) values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b'),
  ('00000000-0000-0000-0000-00000000000c'), ('00000000-0000-0000-0000-00000000000d');
insert into auth.identities values
  ('111111111111111111', '00000000-0000-0000-0000-00000000000a', '{"full_name": "Admin"}', 'discord'),
  ('222222222222222222', '00000000-0000-0000-0000-00000000000b', '{"full_name": "Curator"}', 'discord'),
  ('333333333333333333', '00000000-0000-0000-0000-00000000000c', '{"full_name": "Viewer"}', 'discord'),
  ('email-user',         '00000000-0000-0000-0000-00000000000d', '{"email": "x@x"}', 'email');
