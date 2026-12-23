import test from 'node:test';
import assert from 'node:assert/strict';
import { toEntry, groupLog, groupTitle, filterLog, sectorsToUndo, changedSince } from '../src/log.js';

const sector = (id, sid, from, to, at = '2026-12-23T10:00:00Z', who = 'Іван') => toEntry({
  id, created_at: at, actor_name: who, table_name: 'sectors', row_key: sid,
  before: { sid, name: sid, owner: from, controller: from, orig_owner: 'UKR' }, after: { sid, name: sid, owner: to, controller: to, orig_owner: 'UKR' } });

test('one war is one line; another person or another time is a new one', () => {
  const rows = [sector(5, 'd', 'UKR', 'POL', '2026-12-23T10:05:00Z'), sector(4, 'c', 'UKR', 'POL', '2026-12-23T10:00:04Z', 'Оля'),
    sector(3, 'b', 'UKR', 'POL', '2026-12-23T10:00:01Z'), sector(2, 'a', 'UKR', 'POL')];
  const g = groupLog(rows);
  assert.deepEqual(g.map((x) => x.items.length), [1, 1, 2]);
  assert.equal(groupTitle(g[2]), 'b, a: UKR/UKR → POL/POL');
});

test('a long save (more than 10 s in all) is still one line', () => {
  const rows = [16, 8, 0].map((s) => sector(s, `s${s}`, 'UKR', 'POL', `2026-12-23T10:00:${String(s).padStart(2, '0')}Z`));
  assert.equal(groupLog(rows).length, 1);
});

test('a name with a colon does not break the title', () => {
  const g = groupLog([sector(2, 'Район: північ', 'UKR', 'POL'), sector(1, 'b', 'UKR', 'POL')]);
  assert.equal(groupTitle(g[0]), 'Район: північ, b: UKR/UKR → POL/POL');
});

test('filters by person and country', () => {
  const rows = [sector(1, 'a', 'UKR', 'POL'), sector(2, 'b', 'BLR', 'RUS', undefined, 'Оля'), { who: 'demo', text: '3 р-н(ів) → POL' }];
  assert.equal(filterLog(rows, { who: 'Оля' }).length, 1);
  assert.equal(filterLog(rows, { country: 'POL' }).length, 2);
  assert.equal(filterLog(rows, { country: 'UKR', who: 'Оля' }).length, 0);
  assert.equal(filterLog(rows).length, 3);
});

test('undoing two changes of one district goes back to before the first', () => {
  const rows = [sector(2, 'a', 'POL', 'DEU'), sector(1, 'a', 'UKR', 'POL')]; // newest first
  assert.deepEqual(sectorsToUndo(rows), [{ sid: 'a', owner: 'UKR', controller: 'UKR', was: { owner: 'DEU', controller: 'DEU' }, orig: 'UKR' }]);
});

test('warns about districts that were changed again later', () => {
  const undo = sectorsToUndo([sector(1, 'a', 'UKR', 'POL')]);
  assert.equal(changedSince(undo, () => ({ owner: 'POL', controller: 'POL' })).length, 0);
  assert.equal(changedSince(undo, () => ({ owner: 'DEU', controller: 'DEU' })).length, 1);
  assert.equal(changedSince(undo, () => null).length, 1, 'back at the start owner, not at POL');
});

const ROW = { name: 'n', owner: 'UKR', controller: 'UKR', country_code: 'UKR', alliance_id: 'nato' };
test('every kind of row is readable', () => {
  const kinds = ['countries', 'custom_sectors', 'sector_shapes', 'alliances', 'alliance_members', 'front_lines', 'staff', 'drawing', 'drawing-undo', 'restore-districts', 'wipe', 'other'];
  for (const table_name of kinds) for (const [before, after] of [[null, ROW], [ROW, null], [ROW, { ...ROW, owner: 'POL' }]]) {
    const e = toEntry({ id: 1, created_at: '2026-01-01', table_name, row_key: 'k', before, after });
    assert.ok(e.text && !/undefined|null|NaN/.test(e.text), `${table_name}: ${e.text}`);
  }
});

test('a drawing can be undone once, a country goes back to its old data', () => {
  const d = { id: 7, created_at: '2026-01-01', table_name: 'drawing', row_key: '3', before: {}, after: { name: 'R', owner: 'UKR', controller: 'BLR' } };
  assert.equal(toEntry(d).undo, 7);
  assert.equal(toEntry({ ...d, after: { ...d.after, undone: true } }).undo, null);
  const c = toEntry({ id: 8, created_at: '2026-01-01', table_name: 'countries', row_key: 'UKR', before: { code: 'UKR', color: '#1', updated_at: 'x' }, after: { code: 'UKR', color: '#2' } });
  assert.deepEqual(c.undo, { code: 'UKR', patch: { color: '#1' } });
});
