-- Every check is one line: what is tried, by whom, and what must happen. Run with run.sh.
\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
create table t_results (n serial, ok boolean, what text, detail text);
grant all on t_results to public; grant usage on sequence t_results_n_seq to public;
grant create on schema public to public;

create function t(who text) returns void language plpgsql as $$   -- become: admin, curator, viewer, email, anon
declare u uuid := case who when 'admin' then '00000000-0000-0000-0000-00000000000a' when 'curator' then '00000000-0000-0000-0000-00000000000b'
  when 'viewer' then '00000000-0000-0000-0000-00000000000c' when 'email' then '00000000-0000-0000-0000-00000000000d' end::uuid;
begin
  if u is null then perform set_config('request.jwt.claims', '', false); perform set_config('role', 'anon', false);
  -- everybody lies about the id in the part of the session a user can edit
  else perform test_login(u, '{"provider_id": "111111111111111111", "sub": "111111111111111111", "full_name": "Fake"}');
    perform set_config('role', 'authenticated', false); end if;
end $$;
create function fails(what text, q text, like_ text default '%') returns void language plpgsql as $$
begin
  execute q;
  insert into t_results (ok, what, detail) values (false, what, 'was allowed');
exception when others then
  insert into t_results (ok, what, detail) values (sqlerrm ilike like_, what, sqlerrm);
end $$;
create function works(what text, q text) returns void language plpgsql as $$
begin
  execute q; insert into t_results (ok, what) values (true, what);
exception when others then insert into t_results (ok, what, detail) values (false, what, sqlerrm);
end $$;
create function touches(what text, q text, want int) returns void language plpgsql as $$   -- rows changed or read
declare n int;
begin
  execute q; get diagnostics n = row_count;
  insert into t_results (ok, what, detail) values (n = want, what, n || ' rows, expected ' || want);
exception when others then insert into t_results (ok, what, detail) values (want = 0, what, sqlerrm);
end $$;
create function same(what text, got text, want text) returns void language sql as $$
  insert into t_results (ok, what, detail) values (got is not distinct from want, what, format('got %s, expected %s', got, want)) $$;
create function map_state() returns text language sql security definer as $$   -- fingerprint of the whole map
  select md5(concat_ws('|', (select string_agg(sid || owner || controller, ',' order by sid) from sectors),
    (select string_agg(concat_ws(':', id, name, owner, controller, md5(geometry::text)), ',' order by id) from custom_sectors),
    (select string_agg(sid || coalesce(md5(geometry::text), '-'), ',' order by sid) from sector_shapes),
    (select string_agg(concat_ws(':', id, geometry), ',' order by id) from front_lines),
    (select string_agg(code || coalesce(overlord, ''), ',' order by code) from countries))) $$;
create function map_content() returns text language sql security definer as $$   -- the same without row numbers
  select md5(concat_ws('|', (select string_agg(sid || owner || controller, ',' order by sid) from sectors),
    (select string_agg(x, ',' order by id) from (select id, concat_ws(':', name, note, owner, controller, md5(geometry::text)) x from custom_sectors) c),
    (select string_agg(sid || coalesce(md5(geometry::text), '-'), ',' order by sid) from sector_shapes),
    (select string_agg(x, ',' order by x) from (select concat_ws(':', war_name, geometry) x from front_lines) f),
    (select string_agg(code || coalesce(overlord, ''), ',' order by code) from countries))) $$;

insert into staff values ('111111111111111111', 'admin', 'Admin'), ('222222222222222222', 'curator', 'Curator');
create temp table start as select jsonb_build_object(
  'sectors', (select jsonb_agg(jsonb_build_array(o->>'sid', o->>'owner', o->>'controller')) from jsonb_array_elements(s->'overrides') o),
  'overlords', coalesce((select jsonb_agg(jsonb_build_object('code', c->>'code', 'overlord', c->>'overlord')) from jsonb_array_elements(s->'countries') c where c->>'overlord' is not null), '[]'),
  'codes', (select jsonb_agg(c->>'code') from jsonb_array_elements(s->'countries') c),
  'custom', (select jsonb_agg(jsonb_build_object('name', c->>'name', 'owner', c->>'owner', 'controller', c->>'controller', 'geometry', c->'geometry')) from jsonb_array_elements(s->'custom') c),
  'shapes', (select jsonb_agg(jsonb_build_object('sid', k, 'geometry', v->'geometry')) from jsonb_each(s->'shapes') as e(k, v))) as j
  from (select pg_read_file(:'state')::jsonb as s) x;
grant all on start to public;
create temp table mem (k text primary key, v text); grant all on mem to public;
insert into mem select 'start map', map_content();

-- ---------- who is who ----------
select t('viewer'); select same('a viewer with a forged id is nobody', is_staff()::text, 'false');
select t('email');  select same('an e-mail account with a forged id is nobody', is_staff()::text, 'false');
select t('anon');   select same('without a sign-in: nobody', is_staff()::text, 'false');
select t('curator'); select same('curator is staff', is_staff()::text, 'true'); select same('curator is not an admin', is_admin()::text, 'false');
select t('admin');  select same('admin is an admin', is_admin()::text, 'true');

-- ---------- reading ----------
select t('anon');
select touches('anyone reads countries', 'select 1 from countries limit 5', 5);
select touches('anyone reads districts', 'select 1 from sectors limit 5', 5);
select touches('the list of staff is closed', 'select 1 from staff', 0);
select touches('the change log is closed', 'select 1 from change_log', 0);
select touches('saved maps are closed', 'select 1 from snapshots', 0);
select touches('the wipe password is closed', 'select 1 from app_secrets', 0);
select t('viewer'); select touches('a viewer cannot list the staff', 'select 1 from staff', 0);
select touches('a viewer cannot read the wipe password', 'select 1 from app_secrets', 0);
select t('curator'); select touches('a curator sees only the own role', 'select 1 from staff', 1);
select t('admin'); select touches('an admin sees the staff', 'select 1 from staff', 2);
select touches('even an admin cannot read the wipe password', 'select 1 from app_secrets', 0);

-- ---------- writing by strangers ----------
select t(w) , touches(w || ' cannot move districts', $q$update sectors set owner = 'POL' where owner = 'UKR'$q$, 0),
  touches(w || ' cannot edit countries', $q$update countries set color = '#000000'$q$, 0),
  touches(w || ' cannot delete drawings', 'delete from custom_sectors where true', 0),
  fails(w || ' cannot add a country', $q$insert into countries (code, name_uk, name_en) values ('XXX', 'x', 'x')$q$),
  fails(w || ' cannot become an admin', $q$insert into staff values ('333333333333333333', 'admin', 'me')$q$),
  fails(w || ' cannot draw', $q$select save_drawing('{"geometry": {"type": "Polygon", "coordinates": []}, "owner": "UKR", "controller": "UKR"}')$q$),
  fails(w || ' cannot restore districts', $q$select restore_districts('{}')$q$),
  fails(w || ' cannot save alliances', $q$select save_alliance('{"id": "x", "name_uk": "x", "name_en": "x", "color": "#000000", "members": []}')$q$),
  fails(w || ' cannot move many districts', $q$select move_districts('[]')$q$),
  fails(w || ' cannot see the owner page', $q$select owner_overview()$q$),
  fails(w || ' cannot set the wipe password', $q$select set_wipe_password('hackhack1')$q$),
  fails(w || ' cannot wipe', $q$select start_wipe('x', '{}')$q$),
  fails(w || ' cannot restore a saved map', 'select admin_restore(1)'),
  fails(w || ' cannot fill the database', $q$select admin_seed('countries', '[]')$q$),
  fails(w || ' cannot make a snapshot', $q$select staff_snapshot('x')$q$),
  fails(w || ' cannot write to the log', $q$insert into change_log (table_name, row_key) values ('x', 'x')$q$),
  fails(w || ' cannot upload flags', $q$insert into storage.objects (bucket_id, name) values ('flags', 'x.png')$q$)
from unnest(array['anon', 'viewer', 'email']) w;

-- ---------- curator ----------
select t('curator');
select touches('a curator moves a district', $q$update sectors set owner = 'POL', controller = 'POL' where sid = (select sid from sectors where owner = 'UKR' order by sid limit 1)$q$, 1);
select fails('a curator cannot rename a district', $q$update sectors set name = 'x' where owner = 'UKR'$q$, '%permission%');
select fails('a curator cannot change the starting owner', $q$update sectors set orig_owner = 'POL' where owner = 'UKR'$q$, '%permission%');
select fails('a curator cannot delete districts', 'delete from sectors where true', '%permission%');
select touches('a curator cannot edit countries', $q$update countries set color = '#000000'$q$, 0);
select touches('a curator cannot promote himself', $q$update staff set role = 'admin' where discord_id = '222222222222222222'$q$, 0);
select fails('a curator cannot add staff', $q$insert into staff values ('444444444444444444', 'admin', 'friend')$q$);
select fails('a curator cannot set the wipe password', $q$select set_wipe_password('longenough')$q$);
select fails('a curator cannot wipe', $q$select start_wipe('longenough', (select j from start))$q$);
select fails('a curator cannot restore a saved map', 'select admin_restore(1)');
select works('a curator adds a front line', $q$insert into front_lines (war_name, geometry) values ('W', '{"type": "LineString", "coordinates": [[1, 1], [2, 2]]}')$q$);
select touches('a curator reads the log', 'select 1 from staff_log() limit 1', 1);
select same('the log has the real name, not the forged one', (select actor_name from staff_log() order by id desc limit 1), 'Curator');

-- ---------- drawings ----------
insert into mem values ('before drawing', map_state());
insert into mem select 'sid', sid from sectors where owner = 'UKR' and sid not in (select sid from sector_shapes) order by sid limit 1;
insert into mem select 'sid2', sid from sector_shapes where geometry is not null order by sid limit 1;
insert into mem select 'cid', id::text from custom_sectors order by id limit 1;
insert into mem select 'edit', jsonb_build_object('name', 'R1', 'owner', 'UKR', 'controller', 'BLR', 'geometry', '{"type": "Polygon", "coordinates": [[[24, 51], [25, 51], [25, 52], [24, 51]]]}'::jsonb,
  'changes', jsonb_build_array(
    jsonb_build_object('kind', 'sector', 'key', (select v from mem where k = 'sid'), 'geometry', null),
    jsonb_build_object('kind', 'sector', 'key', (select v from mem where k = 'sid2'), 'geometry', '{"type": "Polygon", "coordinates": [[[1, 1], [2, 1], [2, 2], [1, 1]]]}'::jsonb),
    jsonb_build_object('kind', 'custom', 'key', 'c' || (select v from mem where k = 'cid'), 'geometry', null)))::text;
select works('a drawing is saved', $q$insert into mem select 'd1', save_drawing((select v::jsonb from mem where k = 'edit'))::text$q$);
select same('the drawing cut the district', (select count(*)::text from sector_shapes where sid = (select v from mem where k = 'sid') and geometry is null), '1');
select same('the drawing removed the older region', (select count(*)::text from custom_sectors where id = (select v::bigint from mem where k = 'cid')), '0');
select same('a drawing is one line in the log', (select count(*)::text from change_log where table_name in ('drawing', 'custom_sectors', 'sector_shapes')), '1');
select same('the log is sent without shapes', (select before::text || (after ? 'marks')::text from staff_log() where table_name = 'drawing'), '{}false');
insert into mem values ('after drawing', map_state());
select fails('a drawing that breaks half-way changes nothing', $q$select save_drawing((select jsonb_set(v::jsonb, '{changes}', '[{"kind": "sector", "key": "no-such-district", "geometry": null}]') from mem where k = 'edit'))$q$);
select fails('a drawing for a country that does not exist', $q$select save_drawing((select jsonb_set(v::jsonb, '{owner}', '"QQQ"') from mem where k = 'edit'))$q$);
select fails('a drawing over a region that is already gone', $q$select save_drawing((select v::jsonb from mem where k = 'edit'))$q$, '%онови сторінку%');
select same('... really nothing', map_state(), (select v from mem where k = 'after drawing'));
select works('a second drawing over the first', $q$insert into mem select 'd2', save_drawing(jsonb_build_object('name', 'R2', 'owner', 'UKR', 'controller', 'UKR',
  'geometry', '{"type": "Polygon", "coordinates": [[[24, 51], [25, 51], [25, 52], [24, 51]]]}'::jsonb,
  'changes', jsonb_build_array(jsonb_build_object('kind', 'custom', 'key', 'c' || (select v from mem where k = 'd1'), 'geometry', '{"type": "Polygon", "coordinates": [[[24, 51], [24.5, 51], [25, 52], [24, 51]]]}'::jsonb))))::text$q$);
select fails('the older drawing cannot be undone first', $q$select undo_drawing((select id from change_log where table_name = 'drawing' order by id limit 1))$q$, '%Спершу скасуй новіші%');
select works('undo the newer drawing', $q$select undo_drawing((select id from change_log where table_name = 'drawing' order by id desc limit 1))$q$);
select same('... the map is as after the first', map_state(), (select v from mem where k = 'after drawing'));
select works('undo the older drawing', $q$select undo_drawing((select id from change_log where table_name = 'drawing' order by id limit 1))$q$);
select same('... the map is exactly as before', map_state(), (select v from mem where k = 'before drawing'));
select fails('a drawing is undone only once', $q$select undo_drawing((select id from change_log where table_name = 'drawing' order by id limit 1))$q$, '%уже скасовано%');
select t('viewer'); select fails('a viewer cannot undo a drawing', 'select undo_drawing(1)', '%Only staff%');

-- ---------- restoring ordinary districts ----------
select t('curator');
select works('ordinary districts back', $q$select restore_districts(jsonb_build_object(
  'custom', jsonb_build_array(jsonb_build_object('id', 'c' || (select v from mem where k = 'cid'), 'geometry', null)),
  'sectors', jsonb_build_array(jsonb_build_object('sid', (select v from mem where k = 'sid2'), 'owner', 'BLR', 'controller', 'BLR'))))$q$);
select same('... the district is whole and has the new owner', (select owner || (select count(*) from sector_shapes x where x.sid = s.sid) from sectors s where sid = (select v from mem where k = 'sid2')), 'BLR0');
select same('... only that district changed hands', (select count(*)::text from sectors where updated_at > now() - interval '1 minute' and owner = 'BLR' and orig_owner <> 'BLR'), '1');

-- ---------- admin: alliances, staff ----------
select t('admin');
select works('an alliance is saved', $q$select save_alliance('{"id": "test", "name_uk": "Т", "name_en": "T", "color": "#123456", "members": ["UKR", "POL"]}')$q$);
select works('... and changed', $q$select save_alliance('{"id": "test", "name_uk": "Т", "name_en": "T", "color": "#123456", "members": ["UKR", "LTU"]}')$q$);
select fails('... a wrong member changes nothing', $q$select save_alliance('{"id": "test", "name_uk": "Т", "name_en": "T", "color": "#123456", "members": ["QQQ"]}')$q$);
select same('... members', (select string_agg(country_code, ',' order by country_code) from alliance_members where alliance_id = 'test'), 'LTU,UKR');
select fails('the last admin cannot be removed', $q$delete from staff where discord_id = '111111111111111111'$q$, '%останній адмін%');
select fails('the last admin cannot be demoted', $q$update staff set role = 'curator' where discord_id = '111111111111111111'$q$, '%останній адмін%');
select works('a second admin is added', $q$insert into staff values ('555555555555555555', 'admin', 'Second')$q$);
select touches('... and removed', $q$delete from staff where discord_id = '555555555555555555'$q$, 1);

-- ---------- many districts in one step ----------
insert into mem values ('before moves', map_state());
create temp table many as select sid, row_number() over (order by sid) as n from (select sid from sectors where owner = 'BRA' and controller = 'BRA' and orig_owner = 'BRA' order by sid limit 3000) x;
grant all on many to public;
create function moved(a text, b text, cut int default 3000) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('owner', o, 'controller', c, 'sids', (select jsonb_agg(sid) from many where n between lo and hi)))
  from (values (a, a, 1, cut / 2), (a, b, cut / 2 + 1, cut)) v(o, c, lo, hi) $$;
select t('curator');
select same('3000 districts move in one step', move_districts(moved('LTU', 'POL'))::text, '3000');
select same('... to the right hands', (select count(*) filter (where owner = 'LTU' and controller = 'LTU') || '/' || count(*) filter (where owner = 'LTU' and controller = 'POL') from sectors where sid in (select sid from many)), '1500/1500');
select same('... each is in the log, at one moment', (select count(*) || '/' || count(distinct created_at) from change_log where table_name = 'sectors' and after->>'owner' = 'LTU' and after->>'orig_owner' = 'BRA'), '3000/1');
select same('the log is read page by page', (with recursive p as (
  select 1 as n, (select min(id) from staff_log(1000)) as last, (select count(*) from staff_log(1000)) as c
  union all select n + 1, (select min(id) from staff_log(1000, p.last)), (select count(*) from staff_log(1000, p.last)) from p where n < 3)
  select sum(c) || '/' || (select count(*) from change_log where id >= (select min(last) from p)) from p), '3000/3000');
select fails('one unknown district: nothing moves', $q$select move_districts(moved('POL', 'POL') || '[{"owner": "POL", "controller": "POL", "sids": ["nope"]}]')$q$, '%Карта змінилась%');
select fails('an unknown country: nothing moves', $q$select move_districts(moved('QQQ', 'QQQ'))$q$);
select same('... really', (select count(*)::text from sectors where owner = 'LTU' and sid in (select sid from many)), '3000');
select same('back again, all is as before', move_districts(moved('BRA', 'BRA'))::text || (map_state() = (select v from mem where k = 'before moves')), '3000true');
select same('a hand-drawn region moves too', move_districts(jsonb_build_array(jsonb_build_object('owner', 'POL', 'controller', 'POL', 'sids', jsonb_build_array('c' || (select min(id) from custom_sectors)))))::text, '1');
select same('... to its new owner', (select owner from custom_sectors order by id limit 1), 'POL');
reset role; update custom_sectors c set owner = l.before->>'owner', controller = l.before->>'controller' from change_log l
  where l.id = (select max(id) from change_log where table_name = 'custom_sectors') and c.id = l.row_key::bigint;
select same('(the region is given back)', map_state(), (select v from mem where k = 'before moves'));
select t('admin');

-- ---------- wipe password ----------
insert into mem values ('season map', map_content());
select same('no password yet', wipe_password_set()::text, 'false');
select same('a wipe without a password set is refused', start_wipe('anything', (select j from start))->>'error', 'unset');
select same('a short password is refused', set_wipe_password('short')->>'error', 'length');
select same('a password longer than bcrypt can check is refused', set_wipe_password(repeat('ї', 40))->>'error', 'length');
select same('the password is set', set_wipe_password('Правильний1')->>'ok', 'true');
select same('it cannot be changed without the old one', set_wipe_password('hacked123')->>'error', 'wrong');
select same('a wrong password is refused', start_wipe('hacked123', (select j from start))->>'error', 'wrong');
select same('an empty one too', start_wipe('', (select j from start))->>'error', 'wrong');
select same('and none at all', start_wipe(null, (select j from start))->>'error', 'wrong');
select same('the fifth wrong attempt locks', start_wipe('hacked123', (select j from start))->>'error', 'locked');
select same('locked: even the right one waits', start_wipe('Правильний1', (select j from start))->>'error', 'locked');
select same('nothing was wiped', map_content(), (select v from mem where k = 'season map'));
select fails('the check itself cannot be called', $q$select check_wipe_password('x')$q$, '%permission%');
reset role; update app_secrets set locked_until = now() - interval '1 second';
select same('the password is kept as a hash', (select (hash like '$2a$10$%')::text from app_secrets), 'true');
select t('admin');
select same('changed with the old one', set_wipe_password('Новий-пароль', 'Правильний1')->>'ok', 'true');
select same('the old one no longer works', start_wipe('Правильний1', (select j from start))->>'error', 'wrong');

-- ---------- wipe and back ----------
reset role;
insert into countries (code, name_uk, name_en) values ('ZZZ', 'Нова', 'New');
update countries set overlord = 'ZZZ' where code = 'POL';
insert into players (discord_id, country_code, confirmed) values ('9', 'ZZZ', true);
update mem set v = map_content() where k = 'season map';
select t('admin');
select fails('a broken starting map is refused', $q$select start_wipe('Новий-пароль', '{"codes": []}')$q$, '%incomplete%');
select fails('a wipe that breaks half-way', $q$select start_wipe('Новий-пароль', (select jsonb_set(j, '{shapes}', '[{"sid": "nope", "geometry": null}]') from start))$q$);
select same('... changes nothing', map_content(), (select v from mem where k = 'season map'));
select same('the wipe runs', start_wipe('Новий-пароль', (select j from start), true)->>'ok', 'true');
select same('... the map is the starting map', map_content(), (select v from mem where k = 'start map'));
select same('... countries of the season are gone', (select count(*)::text from countries where code = 'ZZZ'), '0');
select same('... the wipe is in the log', (select row_key from staff_log() order by id desc limit 1), 'wipe');
select fails('the old wipe without a password is gone', $q$select admin_wipe('{}', false)$q$, '%does not exist%');
select works('the saved map comes back', $q$select admin_restore((select max(id) from snapshots where note = 'before wipe'))$q$);
select same('... exactly', map_content(), (select v from mem where k = 'season map'));
reset role;
do $$ begin for i in 1..15 loop perform take_snapshot('before restore'); end loop; end $$;
select same('old snapshots are removed', (select count(*)::text from snapshots where note = 'before restore'), '10');
select same('... but not of other kinds', (select count(*)::text from snapshots where note = 'before wipe'), '1');

-- ---------- owner ----------
update auth.users set last_sign_in_at = '2026-01-02 03:04:05+00' where id = '00000000-0000-0000-0000-00000000000b';
-- Discord sends an empty display name for people who never set one
reset role; update auth.identities set identity_data = '{"custom_claims": {"global_name": ""}, "full_name": "login"}' where provider_id = '111111111111111111';
select t('admin'); select same('no display name: the login is shown', current_discord_name() || ',' || (select x->>'name' from jsonb_array_elements(owner_overview()->'staff') x where x->>'discord_id' = '111111111111111111'), 'login,login');
select t('curator'); select fails('a curator cannot see the owner page', 'select owner_overview()', '%лише для власників%');
select fails('a curator cannot become the owner', $q$insert into staff values ('222222222222222222', 'owner', 'me') on conflict (discord_id) do update set role = excluded.role$q$);
select t('admin');
select same('no owner yet: an admin sees the page', owner_overview()->>'has_owner', 'false');
select fails('an admin cannot make himself the owner', $q$update staff set role = 'owner' where discord_id = '111111111111111111'$q$, '%лише власник%');
select fails('... nor add one', $q$insert into staff values ('666666666666666666', 'owner', 'x')$q$, '%лише власник%');
reset role; select set_config('request.jwt.claims', '', false);
select works('the first owner is named in the SQL editor', $q$insert into staff values ('333333333333333333', 'owner', 'Owner')$q$);
select t('admin');
select fails('now admins do not see the page', 'select owner_overview()', '%лише для власників%');
select fails('an admin cannot remove the owner', $q$delete from staff where discord_id = '333333333333333333'$q$, '%лише власник%');
select fails('an admin cannot demote the owner', $q$update staff set role = 'curator' where discord_id = '333333333333333333'$q$, '%лише власник%');
select fails('... nor through «add a person»', $q$insert into staff values ('333333333333333333', 'curator', 'x') on conflict (discord_id) do update set role = excluded.role$q$, '%лише власник%');
select works('an admin still adds curators', $q$insert into staff values ('777777777777777777', 'curator', 'New')$q$);
select t('viewer');
select same('the owner is staff and an admin', is_staff()::text || is_admin()::text, 'truetrue');
create temp table o as select owner_overview() as j;
select same('the page lists the whole team, owners first', (select string_agg(x->>'role', ',') from o, jsonb_array_elements(j->'staff') x), 'owner,admin,curator,curator');
select same('... with real names', (select x->>'name' from o, jsonb_array_elements(j->'staff') x where x->>'discord_id' = '222222222222222222'), 'Curator');
select same('... the last sign-in', (select x->>'last_sign_in' from o, jsonb_array_elements(j->'staff') x where x->>'discord_id' = '222222222222222222') is not null || '', 'true');
select same('a big move is one action', (select ((x->>'week')::int < 30)::text from o, jsonb_array_elements(j->'staff') x where x->>'discord_id' = '222222222222222222'), 'true');
select same('30 days of activity, today is not empty', (select jsonb_array_length(j->'days') || ((j->'days'->29->>'actions')::int > 0)::text from o), '30true');
select same('important events: the newest is the new curator', (select j->'events'->0->>'row_key' from o), '777777777777777777');
select same('the numbers of the map', (select (j->'map'->>'occupied') from o), (select count(*)::text from sectors where owner <> controller));
select same('no secret in the answer', (select (j::text ~ '\$2a|hash')::text from o), 'false');
select same('the owner sets a new wipe password without the old one', set_wipe_password('Забув-старий')->>'ok', 'true');
select fails('the last owner stays', $q$update staff set role = 'admin' where discord_id = '333333333333333333'$q$, '%останній власник%');
select works('the owner names another owner', $q$update staff set role = 'owner' where discord_id = '111111111111111111'$q$);
select works('... and may then leave', $q$delete from staff where discord_id = '333333333333333333'$q$);
select t('viewer'); select same('a former owner is nobody', is_staff()::text, 'false');
select t('admin'); select touches('the new owner removes curators', $q$delete from staff where role = 'curator'$q$, 2);
select same('people who edited and are no longer staff are shown', (select string_agg(x->>'discord_id', ',' order by x->>'discord_id') from jsonb_array_elements(owner_overview()->'former') x), '222222222222222222,333333333333333333');
reset role;

\echo
select case when ok then 'ok    ' else 'FAILED' end || ' ' || what || case when ok then '' else ' -> ' || detail end from t_results where not ok order by n;
select count(*) filter (where ok) || ' passed, ' || count(*) filter (where not ok) || ' failed' from t_results;
do $$ begin if exists (select 1 from t_results where not ok) then raise exception 'some checks failed'; end if; end $$;
