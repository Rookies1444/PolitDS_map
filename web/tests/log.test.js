import test from 'node:test';
import assert from 'node:assert/strict';
import { toEntry, groupLog, groupTitle, filterLog, sectorsToUndo, changedSince, wholeGroups, dayName } from '../src/log.js';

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

test('the log is read until its groups are whole', async () => {
  // ids 30..1: a war of 25 districts (30-6), then 5 changes of another person
  const at = (id) => new Date(1e12 + (id > 5 ? 9e6 : id * 6e4)).toISOString();
  const all = Array.from({ length: 30 }, (_, i) => 30 - i).map((id) => ({ id, at: at(id), who: id > 5 ? 'A' : 'B', kind: 'sectors', text: '' }));
  const page = async (before) => all.filter((r) => before === null || r.id < before).slice(0, 10);
  const first = await wholeGroups(page, null, 10);
  assert.equal(first.more, true);
  assert.equal(groupLog(first.rows)[0].items.length, 25, 'the whole war, though a page has only 10 lines');
  assert.equal(first.rows.length, 29, 'the last group might go on in the next page: it is left for later');
  const rest = await wholeGroups(page, first.rows.at(-1).id, 10);
  assert.deepEqual([rest.rows.length, rest.more], [1, false]);
});
test('names of days', () => {
  const now = new Date(2026, 0, 1, 0, 30);
  assert.equal(dayName(new Date(2026, 0, 1, 0, 5), now), 'Сьогодні');
  assert.equal(dayName(new Date(2025, 11, 31, 23, 59), now), 'Вчора');
  assert.match(dayName(new Date(2025, 11, 30), now), /30 грудня 2025/);
});

test('a change and its undoing seconds later are two lines, not one', () => {
  const rows = [sector(4, 'B', 'POL', 'UKR', '2026-12-23T10:00:05Z'), sector(3, 'A', 'POL', 'UKR', '2026-12-23T10:00:05Z'),
    sector(2, 'B', 'UKR', 'POL', '2026-12-23T10:00:00Z'), sector(1, 'A', 'UKR', 'POL', '2026-12-23T10:00:00Z')];
  const g = groupLog(rows);
  assert.deepEqual(g.map((x) => x.items.map((r) => r.id)), [[4, 3], [2, 1]]);
  assert.match(groupTitle(g[0]), /POL\/POL → UKR\/UKR/);
});
