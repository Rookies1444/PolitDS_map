-- PolitDS Interactive Map - safety: who is who, the wipe password, saving in one step.
-- Run in Supabase -> SQL Editor after schema.sql, wipe.sql and bot.sql. Safe to run again.

-- ---------- Who is editing ----------
-- The Discord id must come from auth.identities, which only the sign-in itself writes. The user_metadata in the
-- session (used before) can be changed by the user from the browser: anyone could write an admin's id there.
create or replace function current_discord_id() returns text
language sql stable security definer set search_path = '' as $$
  select i.provider_id from auth.identities i where i.user_id = auth.uid() and i.provider = 'discord' limit 1
$$;

create or replace function current_discord_name() returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(btrim(i.identity_data -> 'custom_claims' ->> 'global_name'), ''), i.identity_data ->> 'full_name', i.identity_data ->> 'name')
  from auth.identities i where i.user_id = auth.uid() and i.provider = 'discord' limit 1
$$;

create or replace function staff_role() returns text
language sql stable security definer set search_path = '' as $$
  select s.role from public.staff s where s.discord_id = public.current_discord_id()
$$;
create or replace function is_admin() returns boolean
language sql stable set search_path = '' as $$ select coalesce(public.staff_role() in ('admin', 'owner'), false) $$;
create or replace function is_staff() returns boolean
language sql stable set search_path = '' as $$ select coalesce(public.staff_role() in ('owner', 'admin', 'curator'), false) $$;
grant execute on function current_discord_id(), current_discord_name(), staff_role(), is_admin(), is_staff() to anon, authenticated;

create or replace function log_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r jsonb := to_jsonb(coalesce(new, old));
begin
  insert into change_log (actor, actor_name, table_name, row_key, before, after)
  values (
    current_discord_id(), current_discord_name(), tg_table_name,
    coalesce(r ->> 'sid', r ->> 'code', r ->> 'id', r ->> 'discord_id', (r ->> 'alliance_id') || ':' || (r ->> 'country_code'), '?'),
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end
  );
  if tg_op = 'UPDATE' and tg_table_name in ('sectors', 'countries') then
    new.updated_at := now();
  end if;
  return coalesce(new, old);
end $$;

-- Curators may move districts, not rename them or change whom they belonged to at the start.
revoke insert, update, delete on sectors from authenticated;
grant update (owner, controller) on sectors to authenticated;

-- ---------- Owner: an admin whose role other admins cannot touch ----------
-- The first owner is named here, in the SQL editor (a Discord id instead of the dots):
--   update staff set role = 'owner' where discord_id = '...';
alter table staff drop constraint if exists staff_role_check;
alter table staff add constraint staff_role_check check (role in ('curator', 'admin', 'owner'));

create or replace function guard_owner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return coalesce(new, old); end if;  -- the SQL editor may do everything
  if ((tg_op <> 'INSERT' and old.role = 'owner') or (tg_op <> 'DELETE' and new.role = 'owner'))
     and staff_role() is distinct from 'owner' then
    raise exception 'Роль власника може змінювати лише власник.';
  end if;
  if tg_op <> 'INSERT' and old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner' or new.discord_id <> old.discord_id) then
    perform pg_advisory_xact_lock(hashtext('politds-staff'));
    if not exists (select 1 from staff where role = 'owner' and discord_id <> old.discord_id) then
      raise exception 'Це останній власник: спершу признач іншого.';
    end if;
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists staff_guard_owner on staff;
create trigger staff_guard_owner before insert or update or delete on staff for each row execute function guard_owner();

-- There is always at least one admin or owner, otherwise nobody could give roles any more.
create or replace function keep_last_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.role in ('admin', 'owner') and (tg_op = 'DELETE' or new.role = 'curator' or new.discord_id <> old.discord_id) then
    perform pg_advisory_xact_lock(hashtext('politds-staff'));
    if not exists (select 1 from staff where role in ('admin', 'owner') and discord_id <> old.discord_id) then
      raise exception 'Це останній адмін: спершу додай іншого.';
    end if;
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists staff_keep_admin on staff;
create trigger staff_keep_admin before update or delete on staff for each row execute function keep_last_admin();

-- Flags: only small pictures.
update storage.buckets set file_size_limit = 1048576, allowed_mime_types = array['image/png'] where id = 'flags';

-- ---------- Saved maps: keep the newest ten of each kind, so they do not fill the free database ----------
create or replace function prune_snapshots() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from snapshots where id in (
    select id from (select id, row_number() over (partition by note order by id desc) as n from snapshots) x where n > 10);
  return null;
end $$;
drop trigger if exists snapshots_prune on snapshots;
create trigger snapshots_prune after insert on snapshots for each statement execute function prune_snapshots();

-- The same as in wipe.sql, but drawn regions and front lines keep their order when they come back.
create or replace function take_snapshot(why text) returns bigint
language plpgsql security definer set search_path = public as $$
declare snap bigint;
begin
  insert into snapshots (created_by, note, data) values (current_discord_id(), why, jsonb_build_object(
    'sectors', (select coalesce(jsonb_agg(jsonb_build_array(sid, owner, controller)), '[]'::jsonb)
                from sectors where owner <> orig_owner or controller <> orig_owner),
    'custom', (select coalesce(jsonb_agg(to_jsonb(c) - 'id' order by c.id), '[]'::jsonb) from custom_sectors c),
    'shapes', (select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) from sector_shapes s),
    'fronts', (select coalesce(jsonb_agg(to_jsonb(f) - 'id' order by f.id), '[]'::jsonb) from front_lines f),
    'countries', (select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) from countries c),
    'alliance_members', (select coalesce(jsonb_agg(to_jsonb(m)), '[]'::jsonb) from alliance_members m)
  )) returning id into snap;
  return snap;
end $$;
revoke all on function take_snapshot(text) from public, anon, authenticated;

-- ---------- Wipe password ----------
-- Only a hash is kept, and nobody can read it through the site. Forgotten password: run
--   delete from app_secrets where name = 'wipe';
-- in the SQL editor and set a new one in the admin panel.
create table if not exists app_secrets (
  name          text primary key,
  hash          text not null,
  fails         int not null default 0,
  locked_until  timestamptz,
  updated_at    timestamptz not null default now()
);
alter table app_secrets enable row level security;   -- no policies: closed for everyone
revoke all on app_secrets from public, anon, authenticated;
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- null = right; otherwise {"error": ...}. It returns the answer instead of raising an exception, because an
-- exception would also take back the count of wrong attempts.
create or replace function check_wipe_password(password text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.app_secrets;
begin
  select * into s from public.app_secrets where name = 'wipe' for update;
  if not found then return '{"error": "unset"}'; end if;
  if s.locked_until > now() then
    return jsonb_build_object('error', 'locked', 'minutes', ceil(extract(epoch from s.locked_until - now()) / 60));
  end if;
  if password is not null and s.hash = extensions.crypt(password, s.hash) then
    update public.app_secrets set fails = 0, locked_until = null where name = 'wipe';
    return null;
  end if;
  update public.app_secrets set
    fails = case when s.fails >= 4 then 0 else s.fails + 1 end,
    locked_until = case when s.fails >= 4 then now() + interval '15 minutes' end
  where name = 'wipe';
  insert into public.change_log (actor, actor_name, table_name, row_key, after)
    values (public.current_discord_id(), public.current_discord_name(), 'wipe', 'wrong password', '{}');
  if s.fails >= 4 then return '{"error": "locked", "minutes": 15}'; end if;
  return jsonb_build_object('error', 'wrong', 'left', 4 - s.fails);
end $$;
revoke all on function check_wipe_password(text) from public, anon, authenticated;

create or replace function wipe_password_set() returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only an admin'; end if;
  return exists (select 1 from app_secrets where name = 'wipe');
end $$;

-- The first password: any admin. Changing it needs the old one, except for an owner (a forgotten password).
create or replace function set_wipe_password(new_password text, old_password text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare bad jsonb;
begin
  if not is_admin() then raise exception 'Only an admin'; end if;
  if coalesce(length(new_password), 0) < 8 or octet_length(new_password) > 72 then return '{"error": "length"}'; end if;
  perform pg_advisory_xact_lock(hashtext('politds-wipe-password'));
  if staff_role() <> 'owner' and exists (select 1 from app_secrets where name = 'wipe') then
    bad := check_wipe_password(old_password);
    if bad is not null then return bad; end if;
  end if;
  insert into app_secrets (name, hash) values ('wipe', extensions.crypt(new_password, extensions.gen_salt('bf', 10)))
    on conflict (name) do update set hash = excluded.hash, fails = 0, locked_until = null, updated_at = now();
  insert into change_log (actor, actor_name, table_name, row_key, after)
    values (current_discord_id(), current_discord_name(), 'wipe', 'password', '{}');
  return '{"ok": true}';
end $$;

-- A new wipe, all in one step: if anything fails, nothing changes.
-- start: { sectors: [[sid, owner, controller]...], overlords: [{code, overlord}...], codes: [starting countries],
--          custom: [{name, owner, controller, geometry}...], shapes: [{sid, geometry}...] }
drop function if exists admin_wipe(jsonb, boolean);
create or replace function start_wipe(password text, start jsonb, reset_countries boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare snap bigint; bad jsonb;
begin
  if not is_admin() then raise exception 'Only an admin can start a new wipe'; end if;
  if jsonb_typeof(start->'sectors') is distinct from 'array' or jsonb_typeof(start->'custom') is distinct from 'array'
     or jsonb_typeof(start->'shapes') is distinct from 'array' or jsonb_typeof(start->'overlords') is distinct from 'array'
     or coalesce(jsonb_array_length(start->'codes'), 0) < 100 then
    raise exception 'The starting map is incomplete';
  end if;
  bad := check_wipe_password(password);
  if bad is not null then return bad; end if;
  perform pg_advisory_xact_lock(hashtext('politds-map'));
  perform set_config('politds.seeding', 'on', true);
  snap := take_snapshot('before wipe');

  delete from custom_sectors where true;  -- «where true»: Supabase refuses a DELETE without WHERE
  delete from sector_shapes where true;
  delete from front_lines where true;
  update sectors s set owner = coalesce(r.owner, s.orig_owner), controller = coalesce(r.controller, s.orig_owner), updated_at = now()
    from sectors x left join (select e->>0 as sid, e->>1 as owner, e->>2 as controller from jsonb_array_elements(start->'sectors') e) r
      on r.sid = x.sid
    where x.sid = s.sid and (s.owner <> coalesce(r.owner, s.orig_owner) or s.controller <> coalesce(r.controller, s.orig_owner));
  insert into custom_sectors (name, note, owner, controller, geometry)
    select name, 'start', owner, controller, geometry
    from jsonb_to_recordset(start->'custom') as r(name text, owner text, controller text, geometry jsonb);
  insert into sector_shapes (sid, geometry)
    select sid, nullif(geometry, 'null'::jsonb) from jsonb_to_recordset(start->'shapes') as r(sid text, geometry jsonb);

  if reset_countries then
    update countries c set overlord = r.overlord
      from countries x left join jsonb_to_recordset(start->'overlords') as r(code text, overlord text) on r.code = x.code
      where x.code = c.code and c.overlord is distinct from r.overlord;
    update players set country_code = null, confirmed = false
      where country_code is not null and not (start->'codes' ? country_code);
    delete from countries where not (start->'codes' ? code);
  end if;
  insert into change_log (actor, actor_name, table_name, row_key, after)
    values (current_discord_id(), current_discord_name(), 'wipe', 'wipe', jsonb_build_object('snapshot', snap));
  return jsonb_build_object('ok', true, 'snapshot', snap);
end $$;

-- ---------- Drawings, in one step ----------
-- edit: { name, owner, controller, geometry, changes: [{ kind: 'custom'|'sector', key, geometry|null }] }
-- One line in the change log keeps the old shapes, so the drawing can be undone (undo_drawing).
create or replace function save_drawing(edit jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  new_id bigint; ch jsonb; g jsonb; k text;
  prev_custom jsonb := '[]'; prev_shapes jsonb := '[]'; marks jsonb := '{}';
begin
  if not is_staff() then raise exception 'Only staff can draw'; end if;
  if coalesce(edit->'geometry'->>'type', '') not in ('Polygon', 'MultiPolygon') then raise exception 'No shape in the drawing'; end if;
  perform pg_advisory_xact_lock(hashtext('politds-map'));
  perform set_config('politds.seeding', 'on', true);  -- one log line instead of one per district

  insert into custom_sectors (name, geometry, owner, controller)
    values (left(edit->>'name', 200), edit->'geometry', edit->>'owner', edit->>'controller') returning id into new_id;
  marks := jsonb_build_object('c' || new_id, md5((edit->'geometry')::text));

  for ch in select * from jsonb_array_elements(coalesce(edit->'changes', '[]')) loop
    k := ch->>'key';
    g := nullif(ch->'geometry', 'null'::jsonb);
    if ch->>'kind' = 'custom' then
      prev_custom := prev_custom || coalesce((select jsonb_agg(to_jsonb(c)) from custom_sectors c where c.id = substr(k, 2)::bigint), '[]');
      if g is null then delete from custom_sectors where id = substr(k, 2)::bigint;
      else update custom_sectors set geometry = g where id = substr(k, 2)::bigint; end if;
      if not found then raise exception 'Карта змінилась, поки ти малював: онови сторінку і спробуй ще раз.'; end if;
    else
      prev_shapes := prev_shapes || jsonb_build_array(coalesce(
        (select jsonb_build_object('sid', sid, 'had', true, 'geometry', geometry) from sector_shapes where sid = k),
        jsonb_build_object('sid', k, 'had', false)));
      insert into sector_shapes (sid, geometry) values (k, g) on conflict (sid) do update set geometry = excluded.geometry;
    end if;
    marks := marks || jsonb_build_object(k, coalesce(md5(g::text), 'gone'));
  end loop;

  insert into change_log (actor, actor_name, table_name, row_key, before, after) values (
    current_discord_id(), current_discord_name(), 'drawing', new_id::text,
    jsonb_build_object('custom', prev_custom, 'shapes', prev_shapes),
    jsonb_build_object('name', left(edit->>'name', 200), 'owner', edit->>'owner', 'controller', edit->>'controller',
      'districts', jsonb_array_length(coalesce(edit->'changes', '[]')), 'marks', marks));
  return new_id;
end $$;

create or replace function undo_drawing(log_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare l change_log; m record; now_mark text; x jsonb;
begin
  if not is_staff() then raise exception 'Only staff can undo'; end if;
  perform pg_advisory_xact_lock(hashtext('politds-map'));
  select * into l from change_log where id = log_id and table_name = 'drawing' for update;
  if not found then raise exception 'Немає такого запису в журналі.'; end if;
  if l.after ? 'undone' then raise exception 'Цей малюнок уже скасовано.'; end if;
  -- only while nothing was drawn over it: otherwise the old shapes would overlap the newer ones
  for m in select key, value from jsonb_each_text(l.after->'marks') loop
    if left(m.key, 1) = 'c' and substr(m.key, 2) ~ '^\d+$' then
      select md5(geometry::text) into now_mark from custom_sectors where id = substr(m.key, 2)::bigint;
    else
      select coalesce(md5(geometry::text), 'gone') into now_mark from sector_shapes where sid = m.key;
    end if;
    if coalesce(now_mark, 'gone') <> m.value then
      raise exception 'Після цього малюнка тут уже малювали ще. Спершу скасуй новіші малюнки.';
    end if;
  end loop;
  perform set_config('politds.seeding', 'on', true);
  delete from custom_sectors where id = l.row_key::bigint;
  for x in select * from jsonb_array_elements(l.before->'custom') loop
    insert into custom_sectors select * from jsonb_populate_record(null::custom_sectors, x)
      on conflict (id) do update set geometry = excluded.geometry;
  end loop;
  for x in select * from jsonb_array_elements(l.before->'shapes') loop
    if (x->>'had')::boolean then update sector_shapes set geometry = nullif(x->'geometry', 'null'::jsonb) where sid = x->>'sid';
    else delete from sector_shapes where sid = x->>'sid'; end if;
  end loop;
  update change_log set after = after || '{"undone": true}' where id = log_id;
  insert into change_log (actor, actor_name, table_name, row_key, after)
    values (current_discord_id(), current_discord_name(), 'drawing-undo', l.row_key, jsonb_build_object('name', l.after->>'name'));
end $$;

-- «Повернути звичайні райони» in one step. plan: { custom: [{id, geometry|null}], sectors: [{sid, owner, controller}] }
create or replace function restore_districts(plan jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare snap bigint; ch jsonb;
begin
  if not is_staff() then raise exception 'Only staff can change the map'; end if;
  perform pg_advisory_xact_lock(hashtext('politds-map'));
  snap := take_snapshot('before restore districts');
  perform set_config('politds.seeding', 'on', true);
  for ch in select * from jsonb_array_elements(coalesce(plan->'custom', '[]')) loop
    if nullif(ch->'geometry', 'null'::jsonb) is null then delete from custom_sectors where id = substr(ch->>'id', 2)::bigint;
    else update custom_sectors set geometry = ch->'geometry' where id = substr(ch->>'id', 2)::bigint; end if;
  end loop;
  delete from sector_shapes where sid in (select e->>'sid' from jsonb_array_elements(coalesce(plan->'sectors', '[]')) e);
  update sectors s set owner = e->>'owner', controller = e->>'controller', updated_at = now()
    from jsonb_array_elements(coalesce(plan->'sectors', '[]')) e where s.sid = e->>'sid';
  insert into change_log (actor, actor_name, table_name, row_key, after) values (current_discord_id(), current_discord_name(),
    'restore-districts', snap::text, jsonb_build_object('districts', jsonb_array_length(coalesce(plan->'sectors', '[]'))));
  return snap;
end $$;

-- An alliance and its members in one step. a: { id, name_uk, name_en, color, members: [codes] }
create or replace function save_alliance(a jsonb) returns void
language plpgsql security invoker set search_path = public as $$   -- invoker: the access rules of the tables apply
begin
  insert into alliances (id, name_uk, name_en, color) values (a->>'id', a->>'name_uk', a->>'name_en', a->>'color')
    on conflict (id) do update set name_uk = excluded.name_uk, name_en = excluded.name_en, color = excluded.color;
  delete from alliance_members where alliance_id = a->>'id' and not (a->'members' ? country_code);
  insert into alliance_members (alliance_id, country_code) select a->>'id', jsonb_array_elements_text(a->'members')
    on conflict do nothing;
end $$;

-- ---------- Many districts in one step: all of them or none ----------
-- moves: [{ owner, controller, sids: [district id, or c<number> for a hand-drawn region] }]
create or replace function move_districts(moves jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare m jsonb; ids text[]; done int; n int; total int := 0;
begin
  if not is_staff() then raise exception 'Only staff can move districts'; end if;
  perform pg_advisory_xact_lock(hashtext('politds-map'));
  for m in select * from jsonb_array_elements(moves) loop
    select array_agg(distinct x) into ids from jsonb_array_elements_text(m->'sids') x;
    if ids is null then continue; end if;
    update sectors set owner = m->>'owner', controller = m->>'controller' where sid = any(ids);
    get diagnostics done = row_count;
    update custom_sectors set owner = m->>'owner', controller = m->>'controller' where 'c' || id = any(ids);
    get diagnostics n = row_count;
    if done + n <> cardinality(ids) then raise exception 'Карта змінилась: частини районів уже немає. Онови сторінку і спробуй ще раз.'; end if;
    total := total + done + n;
  end loop;
  return total;
end $$;

-- ---------- The owner's page ----------
-- One answer with everything it shows. While nobody is an owner yet, admins may look at it.
create or replace function owner_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare has_owner boolean := exists (select 1 from staff where role = 'owner');
begin
  if not (coalesce(staff_role() = 'owner', false) or (is_admin() and not has_owner)) then
    raise exception 'Ця сторінка лише для власників.';
  end if;
  return jsonb_build_object(
    'has_owner', has_owner,
    'staff', (select coalesce(jsonb_agg(to_jsonb(x) order by array_position(array['owner', 'admin', 'curator'], x.role), x.last_change desc nulls last, x.discord_id), '[]') from (
      -- an action: everything one person saved at one moment, however many districts it was
      select s.discord_id, s.role, s.note, i.identity_data ->> 'avatar_url' as avatar, u.last_sign_in_at as last_sign_in,
        coalesce(nullif(btrim(i.identity_data -> 'custom_claims' ->> 'global_name'), ''), i.identity_data ->> 'full_name', i.identity_data ->> 'name') as name,
        a.week, a.month, a.last_change
      from staff s
      left join auth.identities i on i.provider = 'discord' and i.provider_id = s.discord_id
      left join auth.users u on u.id = i.user_id
      cross join lateral (
        select count(distinct (table_name, created_at)) filter (where created_at > now() - interval '7 days') as week,
          count(distinct (table_name, created_at)) filter (where created_at > now() - interval '30 days') as month,
          max(created_at) as last_change from change_log where actor = s.discord_id) a) x),
    'former', (select coalesce(jsonb_agg(to_jsonb(x) order by x.last_change desc), '[]') from (
      select actor as discord_id, max(actor_name) as name, count(distinct (table_name, created_at)) as actions, max(created_at) as last_change
      from change_log l where actor is not null and created_at > now() - interval '30 days'
        and not exists (select 1 from staff s where s.discord_id = l.actor) group by actor order by 4 desc limit 20) x),
    'days', (select jsonb_agg(jsonb_build_object('day', to_char(d, 'YYYY-MM-DD'), 'actions', coalesce(c.n, 0), 'people', coalesce(c.p, 0)) order by d)
      from generate_series((now() at time zone 'Europe/Kyiv')::date - 29, (now() at time zone 'Europe/Kyiv')::date, interval '1 day') d
      left join (select (created_at at time zone 'Europe/Kyiv')::date as day, count(distinct (actor, table_name, created_at)) as n, count(distinct actor) as p
        from change_log where actor is not null and created_at > now() - interval '32 days' group by 1) c on c.day = d::date),
    'events', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id desc), '[]') from (
      select id, actor, actor_name, table_name, row_key, before, after, created_at from change_log
      where table_name in ('staff', 'wipe') order by id desc limit 15) x),
    'map', jsonb_build_object(
      'countries', (select count(*) from countries where is_active),
      'players', (select count(*) from players where confirmed),
      'moved', (select count(*) from sectors where owner <> orig_owner),
      'occupied', (select count(*) from sectors where controller <> owner),
      'drawn', (select count(*) from custom_sectors where note is distinct from 'start'),
      'fronts', (select count(*) from front_lines)),
    'wipe', (select jsonb_build_object('password_set', count(*) > 0, 'changed_at', max(updated_at), 'locked_until', max(locked_until)) from app_secrets where name = 'wipe')
      || jsonb_build_object('last_wipe', (select max(created_at) from change_log where table_name = 'wipe' and row_key = 'wipe')),
    'snapshots', (select jsonb_build_object('count', count(*), 'last', max(created_at)) from snapshots),
    'db_bytes', pg_database_size(current_database()));
end $$;

-- The change log without the (large) shapes, newest first; before_id: the next page.
drop function if exists staff_log(int);
create or replace function staff_log(max_rows int default 500, before_id bigint default null) returns table (
  id bigint, actor text, actor_name text, table_name text, row_key text, before jsonb, after jsonb, created_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select l.id, l.actor, l.actor_name, l.table_name, l.row_key,
    case when l.table_name = 'drawing' then '{}'::jsonb else l.before - 'geometry' end, l.after - 'geometry' - 'marks', l.created_at
  from change_log l where before_id is null or l.id < before_id order by l.id desc limit least(max_rows, 2000)
$$;

do $$
declare f text;
begin
  foreach f in array array['wipe_password_set()', 'set_wipe_password(text, text)', 'start_wipe(text, jsonb, boolean)', 'save_drawing(jsonb)',
    'undo_drawing(bigint)', 'restore_districts(jsonb)', 'save_alliance(jsonb)', 'staff_log(int, bigint)', 'move_districts(jsonb)', 'owner_overview()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function log_change(), keep_last_admin(), guard_owner(), prune_snapshots() from public, anon, authenticated;

notify pgrst, 'reload schema';  -- the site sees the new functions at once
select discord_id, role, note from staff order by role, note;  -- check that you know everyone here
