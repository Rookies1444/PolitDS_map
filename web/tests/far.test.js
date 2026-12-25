import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { farFeatures, farPlan, unpack } from '../src/far.js';

const o = (sid, orig, owner, controller = owner) => ({ sid, orig, owner, controller });
const byId = (list) => Object.fromEntries(list.map((x) => [x.sid, x]));

test('a country that was given away completely gets the new colour, nothing else is needed', () => {
  assert.deepEqual(farPlan({ counts: { UKR: 2, BLR: 5 }, overrides: [o('1', 'UKR', 'BLR'), o('2', 'UKR', 'BLR')] }), { main: { UKR: 'BLR' }, mixed: [] });
});
test('a part of a country: the bigger part gives the colour, the rest is drawn', () => {
  const few = [o('1', 'UKR', 'BLR')];
  assert.deepEqual(farPlan({ counts: { UKR: 3 }, overrides: few }), { main: {}, mixed: ['UKR'] });
  const most = [o('1', 'UKR', 'BLR'), o('2', 'UKR', 'BLR')];
  assert.deepEqual(farPlan({ counts: { UKR: 3 }, overrides: most }), { main: { UKR: 'BLR' }, mixed: ['UKR'] });
});
test('occupied but not given away: the colour stays, the stripes are drawn', () => {
  assert.deepEqual(farPlan({ counts: { UKR: 1 }, overrides: [o('1', 'UKR', 'UKR', 'RUS')] }), { main: {}, mixed: ['UKR'] });
});
test('districts that came back are no reason to load anything', () => {
  assert.deepEqual(farPlan({ counts: { UKR: 3 }, overrides: [o('1', 'UKR', 'UKR')] }), { main: {}, mixed: [] });
  assert.deepEqual(farPlan({ counts: { UKR: 3 } }), { main: {}, mixed: [] });
});
test('without the counts nobody is thought to own a whole country', () => {
  assert.deepEqual(farPlan({ counts: null, overrides: [o('1', 'UKR', 'BLR')] }), { main: {}, mixed: ['UKR'] });
});
test('only districts that differ from the colour of the country are drawn', () => {
  const shapes = { UKR: { 1: [[[[0, 0]]]], 2: [[[[1, 1]]]], 3: [[[[2, 2]]]] } };
  const list = [o('1', 'UKR', 'BLR'), o('2', 'UKR', 'BLR', 'POL')];
  const drawn = (main) => farFeatures(shapes, main, byId(list)).map((f) => `${f.properties.owner}/${f.properties.controller}`).join();
  assert.equal(drawn({ UKR: 'BLR' }), 'BLR/POL,UKR/UKR');
  assert.equal(drawn({}), 'BLR/BLR,BLR/POL');
});
test('the packed shapes', () => {
  assert.deepEqual(unpack({ 7: [[[500, 1000, 250, 0, -250, -500]]] }), { 7: [[[[1, 2], [1.5, 2], [1, 1]]]] });
});
test('the real files: known districts, closed rings near the point of the district', () => {
  const dir = new URL('../public/data/', import.meta.url);
  const all = JSON.parse(readFileSync(new URL('districts.json', dir)));
  let n = 0;
  for (const iso of ['UKR', 'BLR', 'POL', 'RUS', 'FJI', 'USA']) {
    const known = new Map(Object.values(all[iso]).flat().map(([sid, , lng, lat]) => [sid, [lng, lat]]));
    for (const [sid, polygons] of Object.entries(unpack(JSON.parse(readFileSync(new URL(`far/${iso}.json`, dir)))))) {
      assert.ok(known.has(sid), `${iso} ${sid}`); n++;
      let near = false;
      for (const [ring] of polygons) {
        assert.ok(ring.length >= 4, sid); assert.deepEqual(ring[0], ring.at(-1), sid);
        const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]), [x, y] = known.get(sid);
        near ||= x > Math.min(...xs) - 0.1 && x < Math.max(...xs) + 0.1 && y > Math.min(...ys) - 0.1 && y < Math.max(...ys) + 0.1;
      }
      assert.ok(near, `${iso} ${sid} is somewhere else`);
    }
  }
  assert.ok(n > 3000, n); assert.ok(existsSync(new URL('far/BRA.json', dir)));
});
