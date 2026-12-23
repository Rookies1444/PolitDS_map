import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { indexDistricts, inBox, ofRegion, ofCountry, bySids, allPicked, boundsOf, groupPicked, planMove, addRecent, middle } from '../src/select.js';
import { pageOf } from '../src/page.js';

const data = { AAA: { r1: [['1', 'One', 10, 10], ['2', 'Two', 11, 10]], '': [['3', 'Three', 179.5, 0]] }, BBB: { r2: [['4', 'Four', -179.5, 0], ['5', 'Five', 12, 12]] } };
const index = indexDistricts(data);
const square = (x, y, r = 1) => ({ type: 'Polygon', coordinates: [[[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r], [x - r, y - r]]] });
const ids = (list) => list.map((d) => d.sid).sort().join();
const none = { shapes: {}, custom: [] };

test('a box takes the districts whose middle is inside', () => {
  assert.equal(ids(inBox(index, [9, 9, 11.5, 11], none)), '1,2');
  assert.equal(ids(inBox(index, [0, 50, 1, 51], none)), '');
});
test('a box over the 180° line, on any copy of the world', () => {
  assert.equal(ids(inBox(index, [179, -1, 181, 1], none)), '3,4');
  assert.equal(ids(inBox(index, [-181, -1, -179, 1], none)), '3,4');
  assert.equal(ids(inBox(index, [539, -1, 541, 1], none)), '3,4');
  assert.equal(ids(inBox(index, [370 - 1, 9, 371.5, 11], none)), '1,2');
});
test('a box as wide as the world takes each district once', () => {
  assert.equal(inBox(index, [-200, -90, 200, 90], none).length, 5);
});
test('districts swallowed by a drawing are not selected, cut ones and drawings are', () => {
  const state = { shapes: { 1: { geometry: null }, 2: { geometry: square(11, 10) } }, custom: [{ id: 'c7', name: 'New', owner: 'BBB', geometry: square(10, 10) }] };
  const got = inBox(index, [9, 9, 11.5, 11], state);
  assert.equal(ids(got), '2,c7');
  assert.ok(got.every((d) => d.overlay), 'both are drawn from their own shape, not from the tiles');
  assert.equal(ids(ofRegion(index, 'r1', state)), '2');
  assert.equal(ids(ofRegion(index, 'no such region', state)), '');
});
test('a country: what it owns now, not at the start', () => {
  const over = { 1: { owner: 'BBB', controller: 'BBB' }, 5: { owner: 'BBB', controller: 'AAA' } };
  const state = { shapes: {}, custom: [{ id: 'c7', owner: 'AAA', geometry: square(0, 0) }] };
  assert.equal(ids(ofCountry(index, 'AAA', state, over)), '2,3,c7');
  assert.equal(ids(ofCountry(index, 'BBB', state, over)), '1,4,5');
});
test('districts by id, also numbers and drawings', () => {
  assert.equal(ids(bySids(index, [1, 'c7', 'gone'], { shapes: {}, custom: [{ id: 'c7', owner: 'AAA', geometry: square(0, 0) }] })), '1,c7');
});
test('selecting the same again takes it out', () => {
  assert.equal(allPicked([{ sid: '1' }], new Map([['1', {}]])), true);
  assert.equal(allPicked([{ sid: '1' }, { sid: '2' }], new Map([['1', {}]])), false);
  assert.equal(allPicked([], new Map()), false);
});
test('bounds go the short way over the 180° line', () => {
  assert.deepEqual(boundsOf([[10, 1], [20, 5]]), [[10, 1], [20, 5]]);
  assert.deepEqual(boundsOf([[179, 0], [-179, 2]]), [[179, 0], [181, 2]]);
  assert.deepEqual(boundsOf([[5, 5]]), [[5, 5], [5, 5]]);
  assert.equal(boundsOf([]), null);
});
test('the middle of a shape is in its largest part', () => {
  const mp = { type: 'MultiPolygon', coordinates: [square(50, 50, 0.1).coordinates, square(10, 20, 3).coordinates] };
  assert.deepEqual(middle(mp), [10, 20]);
});
test('the selection is grouped by owner, the biggest first', () => {
  const g = groupPicked([{ sid: '1', owner: 'A', controller: 'A' }, { sid: '2', owner: 'B', controller: 'A' }, { sid: '3', owner: 'B', controller: 'A' }]);
  assert.deepEqual(g.map((x) => [x.owner, x.controller, x.items.length]), [['B', 'A', 2], ['A', 'A', 1]]);
});
test('an action skips districts that already are like that', () => {
  const info = [{ sid: '1', owner: 'A', controller: 'A', iso: 'A' }, { sid: '2', owner: 'B', controller: 'A', iso: 'B' }, { sid: '3', owner: 'C', controller: 'C', iso: 'C' }];
  assert.deepEqual(planMove('transfer', info, 'A').map((c) => [c.sid, c.owner, c.controller]), [['2', 'A', 'A'], ['3', 'A', 'A']]);
  assert.deepEqual(planMove('occupy', info, 'A').map((c) => [c.sid, c.owner, c.controller]), [['3', 'C', 'A']]);
  assert.deepEqual(planMove('liberate', info).map((c) => [c.sid, c.owner, c.controller]), [['2', 'B', 'B']]);
  assert.deepEqual(planMove('transfer', info, 'A')[0].prev, { owner: 'B', controller: 'A' });
});
test('last used countries', () => {
  assert.deepEqual(addRecent(['A', 'B', 'C'], 'C', 3), ['C', 'A', 'B']);
  assert.deepEqual(addRecent(['A', 'B', 'C'], 'D', 3), ['D', 'A', 'B']);
});
test('the real list: every district of the starting map, each once, with a point on the Earth', () => {
  const read = (f) => JSON.parse(readFileSync(new URL(`../public/data/${f}`, import.meta.url)));
  const real = indexDistricts(read('districts.json'));
  const seed = read('seed_sectors.json');
  assert.equal(real.all.length, seed.length);
  for (const [sid, rid, , iso] of seed) {
    const d = real.byId.get(sid);
    assert.ok(d && d.iso === iso && d.rid === (rid ?? null), sid);
    assert.ok(Math.abs(d.at[0]) <= 180 && Math.abs(d.at[1]) <= 90, sid);
  }
  assert.ok(ofCountry(real, 'UKR', none, {}).length > 400);
});
test('addresses of the pages', () => {
  const p = (hash, pathname = '/PolitDS_map/', search = '') => pageOf({ hash, pathname, search });
  assert.equal(p(''), 'map'); assert.equal(p('#admin'), 'admin'); assert.equal(p('#owner'), 'owner');
  assert.equal(p('', '/PolitDS_map/admin'), 'admin'); assert.equal(p('', '/PolitDS_map/owner/'), 'owner');
  assert.equal(p('', undefined, '?admin&code=1'), 'admin');
  assert.equal(pageOf({ search: '?admin&code=1' }, 'owner'), 'owner', 'a sign-in from the owner page comes back to it');
  assert.equal(pageOf({ hash: '#admin' }, 'owner'), 'admin');
});
