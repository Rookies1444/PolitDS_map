-- PolitDS Interactive Map: database schema for Supabase (PostgreSQL).
-- Run this first in the Supabase SQL editor, then seed.sql, wipe.sql, bot.sql and security.sql (last).

-- ---------- Tables ----------

create table if not exists countries (
  code        text primary key,               -- ISO 3166-1 alpha-3, the same code as in Discord nicknames
  iso2        text,                            -- two-letter code, used for the built-in flag
  name_uk     text not null,
  name_en     text not null,
  flag_url    text,
  color       text not null default '#999999',
  overlord    text references countries(code), -- puppet / colony of
  population  bigint,
  gdp_musd    numeric,                         -- GDP, million USD
  avg_salary  numeric,                         -- USD per month
  avg_tax     numeric,                         -- percent
  label_lng   double precision,
  label_lat   double precision,
  is_active   boolean not null default true,   -- false when the country has dissolved
  updated_at  timestamptz not null default now()
);

create table if not exists regions (
  rid   text primary key,
  code  text,                                  -- starting owner, for grouping only
  name  text not null
);

create table if not exists sectors (
  sid         text primary key,
  rid         text references regions(rid),
  name        text not null,
  orig_owner  text not null,                    -- owner at the wipe; the map tiles already contain it
  owner       text not null references countries(code),      -- de jure
  controller  text not null references countries(code),      -- de facto; differs from owner = occupied
  updated_at  timestamptz not null default now()
);
create index if not exists sectors_rid_idx on sectors(rid);
create index if not exists sectors_changed_idx on sectors(sid) where owner <> orig_owner or controller <> owner;

-- Only the sectors that differ from the tiles. The site downloads just this, not all 49k rows.
create or replace view sector_overrides as
  select sid, owner, controller, orig_owner as orig from sectors where owner <> orig_owner or controller <> owner;

create table if not exists custom_sectors (       -- territory drawn by hand in the admin panel
  id          bigserial primary key,
  source_sid  text references sectors(sid),
  geometry    jsonb not null,                     -- GeoJSON polygon
  name        text,
  note        text,
  owner       text not null references countries(code),
  controller  text not null references countries(code),
  created_at  timestamptz not null default now()
);

-- New shapes of districts cut by a drawing (geometry null = the district is gone, absorbed by its neighbours)
create table if not exists sector_shapes (
  sid       text primary key references sectors(sid),
  geometry  jsonb
);

create table if not exists alliances (
  id       text primary key,
  name_uk  text not null,
  name_en  text not null,
  color    text not null default '#555555'
);

create table if not exists alliance_members (
  alliance_id   text references alliances(id) on delete cascade,
  country_code  text references countries(code) on delete cascade,
  primary key (alliance_id, country_code)
);

create table if not exists front_lines (
  id          bigserial primary key,
  war_name    text,
  color       text,                               -- line colour, '#d7191c' when empty
  geometry    jsonb not null,                     -- GeoJSON LineString
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);

alter table front_lines add column if not exists color text;  -- for databases made before the column existed

create table if not exists players (                 -- filled by the Discord bot
  discord_id    text primary key,
  display_name  text,
  avatar_url    text,
  country_code  text references countries(code),
  confirmed     boolean not null default false,       -- set by an admin when the bot was unsure
  updated_at    timestamptz not null default now()
);

create table if not exists staff (                    -- who may edit
  discord_id  text primary key,
  role        text not null check (role in ('curator', 'admin', 'owner')),
  note        text
);

create table if not exists change_log (
  id          bigserial primary key,
  actor       text,                                 -- Discord id of the editor
  actor_name  text,
  table_name  text not null,
  row_key     text not null,
  before      jsonb,
  after       jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists change_log_time_idx on change_log(created_at desc);

-- ---------- Who is editing ----------

-- Discord id of the signed-in user. From auth.identities, NOT from user_metadata in the session: a user can change
-- that from the browser and would become an admin by writing an admin's id there. See also security.sql.
create or replace function current_discord_id() returns text
language sql stable security definer set search_path = '' as $$
  select i.provider_id from auth.identities i where i.user_id = auth.uid() and i.provider = 'discord' limit 1
$$;

create or replace function staff_role() returns text
language sql stable security definer set search_path = public as $$
  select role from staff where discord_id = current_discord_id()
$$;

create or replace function is_admin() returns boolean
language sql stable as $$ select coalesce(staff_role() in ('admin', 'owner'), false) $$;  -- false, not null, for people without a role

create or replace function is_staff() returns boolean
language sql stable as $$ select coalesce(staff_role() in ('owner', 'admin', 'curator'), false) $$;

-- ---------- Change log ----------

create or replace function log_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  key text;
begin
  key := coalesce(
    to_jsonb(coalesce(new, old)) ->> 'sid',
    to_jsonb(coalesce(new, old)) ->> 'code',
    to_jsonb(coalesce(new, old)) ->> 'id',
    to_jsonb(coalesce(new, old)) ->> 'discord_id',
    (to_jsonb(coalesce(new, old)) ->> 'alliance_id') || ':' || (to_jsonb(coalesce(new, old)) ->> 'country_code'),
    '?'
  );
  insert into change_log (actor, actor_name, table_name, row_key, before, after)
  values (
    current_discord_id(),
    auth.jwt() -> 'user_metadata' ->> 'full_name',
    tg_table_name,
    key,
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end
  );
  if tg_op = 'UPDATE' and tg_table_name in ('sectors', 'countries') then
    new.updated_at := now();
  end if;
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['countries', 'sectors', 'custom_sectors', 'sector_shapes', 'alliances', 'alliance_members', 'front_lines', 'staff'] loop
    execute format('drop trigger if exists %I_log on %I', t, t);
    execute format('create trigger %I_log before insert or update or delete on %I for each row
                    when (current_setting(''politds.seeding'', true) is distinct from ''on'') execute function log_change()', t, t);
  end loop;
end $$;

-- ---------- Access rules (Row Level Security) ----------
-- Everyone can read the map. Curators edit territory and front lines. Admins edit everything.

alter table countries        enable row level security;
alter table regions          enable row level security;
alter table sectors          enable row level security;
alter table custom_sectors   enable row level security;
alter table sector_shapes    enable row level security;
alter table alliances        enable row level security;
alter table alliance_members enable row level security;
alter table front_lines      enable row level security;
alter table players          enable row level security;
alter table staff            enable row level security;
alter table change_log       enable row level security;

do $$
declare t text;
begin
  foreach t in array array['countries', 'regions', 'sectors', 'custom_sectors', 'sector_shapes', 'alliances', 'alliance_members', 'front_lines', 'players'] loop
    execute format('drop policy if exists "%s read" on %I', t, t);
    execute format('create policy "%s read" on %I for select using (true)', t, t);
  end loop;
end $$;

drop policy if exists "sectors staff" on sectors;
create policy "sectors staff" on sectors for update using (is_staff()) with check (is_staff());

drop policy if exists "custom_sectors staff" on custom_sectors;
create policy "custom_sectors staff" on custom_sectors for all using (is_staff()) with check (is_staff());

drop policy if exists "sector_shapes staff" on sector_shapes;
create policy "sector_shapes staff" on sector_shapes for all using (is_staff()) with check (is_staff());

drop policy if exists "front_lines staff" on front_lines;
create policy "front_lines staff" on front_lines for all using (is_staff()) with check (is_staff());

do $$
declare t text;
begin
  foreach t in array array['countries', 'regions', 'alliances', 'alliance_members', 'players', 'staff'] loop
    execute format('drop policy if exists "%s admin" on %I', t, t);
    execute format('create policy "%s admin" on %I for all using (is_admin()) with check (is_admin())', t, t);
  end loop;
end $$;

drop policy if exists "staff read own" on staff;
create policy "staff read own" on staff for select using (discord_id = current_discord_id() or is_admin());

drop policy if exists "change_log staff read" on change_log;
create policy "change_log staff read" on change_log for select using (is_staff());

-- ---------- Live updates for the site ----------
do $$
declare t text;
begin
  foreach t in array array['sectors', 'countries', 'alliances', 'alliance_members', 'custom_sectors', 'sector_shapes', 'front_lines'] loop
    begin
      execute format('alter publication supabase_realtime add table %I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------- Flag pictures (Storage) ----------
-- Public bucket: anyone can see flags; only admins upload or replace them (the admin panel shrinks
-- pictures to at most 240x160 before uploading).
insert into storage.buckets (id, name, public) values ('flags', 'flags', true) on conflict (id) do nothing;
drop policy if exists "flags read" on storage.objects;
create policy "flags read" on storage.objects for select using (bucket_id = 'flags');
drop policy if exists "flags admin write" on storage.objects;
create policy "flags admin write" on storage.objects for insert to authenticated with check (bucket_id = 'flags' and is_admin());
drop policy if exists "flags admin update" on storage.objects;
create policy "flags admin update" on storage.objects for update to authenticated using (bucket_id = 'flags' and is_admin());

-- ---------- First fill from the admin panel ----------
-- Instead of pasting the 5 MB seed.sql into the SQL editor, an admin presses «Заповнити базу» on the site.
-- The site sends the starting data in batches; nothing is written to change_log.
create or replace function admin_seed(kind text, rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if is_admin() is not true then raise exception 'Only an admin can fill the database'; end if;
  perform set_config('politds.seeding', 'on', true);
  if kind = 'countries' then
    insert into countries (code, iso2, name_uk, name_en, color, flag_url, population, gdp_musd, avg_salary, avg_tax, label_lng, label_lat)
    select code, iso2, name_uk, name_en, coalesce(color, '#999999'), flag_url, population, gdp_musd, avg_salary, avg_tax, label_lng, label_lat
    from jsonb_to_recordset(rows) as r(code text, iso2 text, name_uk text, name_en text, color text, flag_url text,
      population bigint, gdp_musd numeric, avg_salary numeric, avg_tax numeric, label_lng double precision, label_lat double precision)
    on conflict (code) do nothing;
  elsif kind = 'overlords' then
    update countries c set overlord = r.overlord
    from jsonb_to_recordset(rows) as r(code text, overlord text) where c.code = r.code;
  elsif kind = 'regions' then
    insert into regions (rid, code, name) select rid, code, name
    from jsonb_to_recordset(rows) as r(rid text, code text, name text) on conflict (rid) do nothing;
  elsif kind = 'sectors' then
    insert into sectors (sid, rid, name, orig_owner, owner, controller)
    select r->>0, nullif(r->>1, ''), r->>2, r->>3, r->>4, r->>5 from jsonb_array_elements(rows) as r
    on conflict (sid) do nothing;
  elsif kind = 'alliances' then
    insert into alliances (id, name_uk, name_en, color) select id, name_uk, name_en, coalesce(color, '#555555')
    from jsonb_to_recordset(rows) as r(id text, name_uk text, name_en text, color text) on conflict (id) do nothing;
  elsif kind = 'alliance_members' then
    insert into alliance_members (alliance_id, country_code) select alliance_id, country_code
    from jsonb_to_recordset(rows) as r(alliance_id text, country_code text) on conflict do nothing;
  elsif kind = 'custom' then
    insert into custom_sectors (name, note, owner, controller, geometry)
    select r.name, 'start', r.owner, r.controller, r.geometry
    from jsonb_to_recordset(rows) as r(name text, owner text, controller text, geometry jsonb)
    where not exists (select 1 from custom_sectors c where c.note = 'start' and c.owner = r.owner and c.name = r.name);
  elsif kind = 'shapes' then
    insert into sector_shapes (sid, geometry) select sid, geometry
    from jsonb_to_recordset(rows) as r(sid text, geometry jsonb) on conflict (sid) do nothing;
  else
    raise exception 'Unknown kind %', kind;
  end if;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function admin_seed(text, jsonb) from public, anon;
grant execute on function admin_seed(text, jsonb) to authenticated;

-- ---------- Table access for the site ----------
-- New Supabase projects no longer open new tables to the API by themselves. Reading is public;
-- writing needs a signed-in user, and the RLS policies above decide who may change what.
grant usage on schema public to anon, authenticated;
grant select on all tables in schema public to anon, authenticated;
grant insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function current_discord_id(), staff_role(), is_admin(), is_staff() to anon, authenticated;

-- The Discord bot (Edge Function) works with the service role: new projects give it no table access by themselves
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
