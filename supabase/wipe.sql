-- PolitDS Interactive Map - a new wipe (map back to the start) with a backup you can return to.
-- Run once in Supabase -> SQL Editor, after schema.sql.
--
-- admin_wipe: saves the current map to `snapshots`, then puts every district back to its starting owner,
--   removes drawn regions, reshaped districts and front lines (the site then sends the starting drawn regions).
--   With reset_countries it also removes countries made during the season and resets vassals.
-- admin_restore: brings a saved map back (for a wipe pressed by mistake).
-- Only admins can run them; nothing is written to the change log.

create table if not exists snapshots (
  id          bigserial primary key,
  created_at  timestamptz not null default now(),
  created_by  text,
  note        text,
  data        jsonb not null
);
alter table snapshots enable row level security;
drop policy if exists "snapshots admin read" on snapshots;
create policy "snapshots admin read" on snapshots for select using (is_admin());
grant select on snapshots to authenticated;
grant all on snapshots to service_role;
grant usage, select on all sequences in schema public to service_role;

create or replace function take_snapshot(why text) returns bigint
language plpgsql security definer set search_path = public as $$
declare snap bigint;
begin
  insert into snapshots (created_by, note, data) values (current_discord_id(), why, jsonb_build_object(
    'sectors', (select coalesce(jsonb_agg(jsonb_build_array(sid, owner, controller)), '[]'::jsonb)
                from sectors where owner <> orig_owner or controller <> orig_owner),
    'custom', (select coalesce(jsonb_agg(to_jsonb(c) - 'id'), '[]'::jsonb) from custom_sectors c),
    'shapes', (select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) from sector_shapes s),
    'fronts', (select coalesce(jsonb_agg(to_jsonb(f) - 'id'), '[]'::jsonb) from front_lines f),
    'countries', (select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb) from countries c),
    'alliance_members', (select coalesce(jsonb_agg(to_jsonb(m)), '[]'::jsonb) from alliance_members m)
  )) returning id into snap;
  return snap;
end $$;
revoke all on function take_snapshot(text) from public, anon, authenticated;

-- start: { sectors: [[sid, owner, controller], ...] districts that do not start with their own country,
--          overlords: [{code, overlord}], codes: [country codes of the starting map] }
create or replace function admin_wipe(start jsonb, reset_countries boolean default false) returns bigint
language plpgsql security definer set search_path = public as $$
declare snap bigint;
begin
  if is_admin() is not true then raise exception 'Only an admin can start a new wipe'; end if;
  perform set_config('politds.seeding', 'on', true);
  snap := take_snapshot('before wipe');

  update sectors set owner = orig_owner, controller = orig_owner, updated_at = now()
    where owner <> orig_owner or controller <> orig_owner;
  update sectors s set owner = r->>1, controller = r->>2, updated_at = now()
    from jsonb_array_elements(start->'sectors') as r where s.sid = r->>0;
  delete from custom_sectors where true;  -- «where true»: Supabase refuses a DELETE without WHERE
  delete from sector_shapes where true;  -- «where true»: Supabase refuses a DELETE without WHERE
  delete from front_lines where true;  -- «where true»: Supabase refuses a DELETE without WHERE

  if reset_countries then
    update countries set overlord = null where overlord is not null;
    update countries c set overlord = r.overlord
      from jsonb_to_recordset(start->'overlords') as r(code text, overlord text) where c.code = r.code;
    update players set country_code = null, confirmed = false
      where country_code is not null and not (start->'codes' ? country_code);
    delete from countries where not (start->'codes' ? code);
  end if;
  return snap;
end $$;
revoke all on function admin_wipe(jsonb, boolean) from public, anon;
grant execute on function admin_wipe(jsonb, boolean) to authenticated;

create or replace function admin_restore(snapshot_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare d jsonb;
begin
  if is_admin() is not true then raise exception 'Only an admin can restore a saved map'; end if;
  select data into d from snapshots where id = snapshot_id;
  if d is null then raise exception 'No saved map %', snapshot_id; end if;
  perform set_config('politds.seeding', 'on', true);
  perform take_snapshot('before restore');  -- the restore itself can be undone too

  -- countries first (they may have been removed by the wipe), vassals after all of them exist
  insert into countries select * from jsonb_populate_recordset(null::countries, d->'countries')
    on conflict (code) do update set
      iso2 = excluded.iso2, name_uk = excluded.name_uk, name_en = excluded.name_en, flag_url = excluded.flag_url,
      color = excluded.color, population = excluded.population, gdp_musd = excluded.gdp_musd,
      avg_salary = excluded.avg_salary, avg_tax = excluded.avg_tax, label_lng = excluded.label_lng,
      label_lat = excluded.label_lat, is_active = excluded.is_active;
  update countries c set overlord = r.overlord
    from jsonb_populate_recordset(null::countries, d->'countries') as r where c.code = r.code
    and c.overlord is distinct from r.overlord;

  update sectors set owner = orig_owner, controller = orig_owner, updated_at = now()
    where owner <> orig_owner or controller <> orig_owner;
  update sectors s set owner = r->>1, controller = r->>2, updated_at = now()
    from jsonb_array_elements(d->'sectors') as r where s.sid = r->>0;

  delete from custom_sectors where true;  -- «where true»: Supabase refuses a DELETE without WHERE
  insert into custom_sectors (source_sid, geometry, name, note, owner, controller, created_at)
    select source_sid, geometry, name, note, owner, controller, coalesce(created_at, now())
    from jsonb_populate_recordset(null::custom_sectors, d->'custom');
  delete from sector_shapes where true;  -- «where true»: Supabase refuses a DELETE without WHERE
  insert into sector_shapes (sid, geometry)
    select sid, geometry from jsonb_populate_recordset(null::sector_shapes, d->'shapes');
  delete from front_lines where true;  -- «where true»: Supabase refuses a DELETE without WHERE
  insert into front_lines (war_name, color, geometry, created_by, created_at)
    select war_name, color, geometry, created_by, coalesce(created_at, now())
    from jsonb_populate_recordset(null::front_lines, d->'fronts');
  insert into alliance_members (alliance_id, country_code)
    select alliance_id, country_code from jsonb_populate_recordset(null::alliance_members, d->'alliance_members') r
    where exists (select 1 from alliances a where a.id = r.alliance_id)
    on conflict do nothing;
end $$;
revoke all on function admin_restore(bigint) from public, anon;
grant execute on function admin_restore(bigint) to authenticated;

-- A saved map before a big change that the change log cannot undo (e.g. «Повернути звичайні райони»).
create or replace function staff_snapshot(why text) returns bigint
language plpgsql security definer set search_path = public as $$
begin
  if is_staff() is not true then raise exception 'Only staff can save the map'; end if;
  return take_snapshot(why);
end $$;
revoke all on function staff_snapshot(text) from public, anon;
grant execute on function staff_snapshot(text) to authenticated;
