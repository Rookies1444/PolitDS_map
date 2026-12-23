// Cutting districts with drawings: whatever is drawn, no land may vanish, double or change hands by accident.
import test from 'node:test';
import assert from 'node:assert/strict';
import pc from 'polygon-clipping';
import { areaKm2, cutWithPolygon, overlaps, restorePlan, ownerOutlines, stampAlong, splitCells, fillCells, cellsToMP, cellAt } from '../src/geoedit.js';

const box = (x, y, w, h = w) => [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]];
const poly = (coords) => ({ type: 'Polygon', coordinates: coords });
const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} is not close to ${b}`);
// 6 x 6 districts of half a degree; the left half belongs to AAA, the right half to BBB
const grid = () => Array.from({ length: 36 }, (_, k) => {
  const i = k % 6, j = (k - i) / 6;
  const owner = i < 3 ? 'AAA' : 'BBB';
  return { key: `s${k}`, kind: 'sector', mp: [box(20 + i / 2, 45 + j / 2, 0.5)], owner, controller: owner };
});
const total = (items) => items.reduce((n, it) => n + areaKm2(it.mp), 0);
/** The map after the drawing: what is left of the old regions plus the new one. */
const after = (items, res) => {
  const ch = new Map(res.changes.map((c) => [c.key, c.mp]));
  return [...items.map((it) => (ch.has(it.key) ? { ...it, mp: ch.get(it.key) ?? [] } : it)), { key: 'new', mp: res.piece ?? [] }].filter((x) => x.mp.length);
};
const noOverlap = (map) => near(areaKm2(pc.union(...map.map((m) => m.mp))), total(map));

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const blob = () => {
  const cx = 20 + rnd() * 3, cy = 45 + rnd() * 3, r = 0.15 + rnd() * 1.2, n = 5 + Math.floor(rnd() * 30);
  const ring = Array.from({ length: n }, (_, k) => {
    const q = r * (0.6 + 0.4 * rnd()), a = (2 * Math.PI * k) / n;
    return [cx + q * Math.cos(a), cy + q * Math.sin(a)];
  });
  return poly([[...ring, ring[0]]]);
};

test('60 random drawings: the land stays the same, nothing overlaps', () => {
  for (let n = 0; n < 60; n++) {
    const items = grid();
    const res = cutWithPolygon(blob(), items);
    if (!res.piece) continue;
    const map = after(items, res);
    near(total(map), total(items), 2e-3);
    noOverlap(map);
  }
});

test('a drawing over the own border takes nothing from the country itself', () => {
  for (let n = 0; n < 40; n++) {
    const items = grid();
    const own = (it) => it.owner === 'AAA';
    const res = cutWithPolygon(blob(), items, { protect: own });
    assert.ok(res.changes.every((c) => !own(items.find((i) => i.key === c.key))), 'an own district was changed');
    if (!res.piece) continue;
    for (const it of items.filter(own)) near(areaKm2(pc.intersection(res.piece, it.mp)), 0, 1e-2);
    near(total(after(items, res)), total(items), 2e-3);
  }
});

test('drawing over an older occupation adds only the new land', () => {
  const items = grid();
  const first = cutWithPolygon(poly(box(21.6, 45.6, 0.8)), items);
  const map1 = after(items, first).map((x) => (x.key === 'new' ? { key: 'c1', kind: 'custom', mp: x.mp, owner: 'BBB', controller: 'AAA' } : x));
  const done = (it) => it.key === 'c1';
  const res = cutWithPolygon(poly(box(21.7, 45.7, 1.1)), map1, { protect: done, keepShape: done });
  assert.ok(!res.changes.some((c) => c.key === 'c1'), 'the old region was cut');
  noOverlap(after(map1, res));
  near(total(after(map1, res)), total(items), 2e-3);
  const inside = cutWithPolygon(poly(box(21.8, 45.8, 0.2)), map1, { protect: done, keepShape: done });
  assert.equal(inside.piece, null);
  assert.ok(overlaps(poly(box(21.8, 45.8, 0.2)), first.piece));
});

test('a drawing in the sea is not a region', () => {
  assert.deepEqual(cutWithPolygon(poly(box(0, 0, 1)), grid()), { piece: null, changes: [] });
});

test('ordinary districts back: whole again, to whoever holds most of them', () => {
  const items = grid();
  const res = cutWithPolygon(poly(box(20, 45, 0.5, 0.4)), items); // most of s0
  const cut = Object.fromEntries(res.changes.map((c) => [c.key, c.mp]));
  const districts = res.changes.map((c) => { const it = items.find((i) => i.key === c.key); return { sid: c.key, orig: it.mp, shape: cut[c.key], owner: it.owner, controller: it.controller }; });
  const plan = restorePlan(districts, [{ id: 'c1', mp: res.piece, owner: 'BBB', controller: 'BBB' }], { focus: new Set(['c1']) });
  assert.deepEqual(plan.sectors.find((s) => s.sid === 's0'), { sid: 's0', owner: 'BBB', controller: 'BBB' });
  assert.equal(plan.customChanges.find((c) => c.id === 'c1').mp, null);
});

test('outlines join regions of one owner', () => {
  const o = ownerOutlines([{ owner: 'A', geometry: poly(box(0, 0, 1)) }, { owner: 'A', geometry: poly(box(1, 0, 1)) }, { owner: 'B', geometry: poly(box(5, 5, 1)) }]);
  assert.equal(o.features.length, 2);
  assert.equal(o.features[0].geometry.coordinates.length, 1);
});

// ---------- brush ----------
const Z = 1 / 4096;
const ring = (r, gap = 0, width = 1) => {
  const cells = new Set();
  const at = (a) => [(0.5 + r * Z * Math.cos(a)) * 360 - 180, (360 / Math.PI) * Math.atan(Math.exp(-r * Z * Math.sin(a) * 2 * Math.PI)) - 90];
  let last = null;
  for (let a = 0; a <= 2 * Math.PI - gap + 1e-9; a += 0.05) { const p = at(a); stampAlong(last ?? p, p, Z, width, (i, j) => cells.add(`${i},${j}`)); last = p; }
  if (!gap) stampAlong(last, at(0), Z, width, (i, j) => cells.add(`${i},${j}`));
  return cells;
};

test('a fast stroke has no gaps', () => {
  const cells = new Set();
  stampAlong([0, 0], [20, 13], Z, 1, (i, j) => cells.add(`${i},${j}`));
  const [i0, j0] = cellAt([0, 0], Z), [i1, j1] = cellAt([20, 13], Z);
  const seen = new Set([`${i0},${j0}`]), todo = [[i0, j0]];
  while (todo.length) {
    const [i, j] = todo.pop();
    for (const di of [-1, 0, 1]) for (const dj of [-1, 0, 1]) { const k = `${i + di},${j + dj}`; if (cells.has(k) && !seen.has(k)) { seen.add(k); todo.push([i + di, j + dj]); } }
  }
  assert.ok(seen.has(`${i1},${j1}`));
});

test('paint bucket: closed, nearly closed, open, painted', () => {
  const c = [2048, 2048];
  const full = fillCells(ring(40), c);
  assert.ok(Math.abs(full.length - Math.PI * 39 ** 2) < 400, String(full.length));
  assert.ok(fillCells(ring(40, 0.15), c).length > 4000, 'a small gap is bridged');
  assert.deepEqual(fillCells(ring(40, 1.5), c), { error: 'open' });
  assert.deepEqual(fillCells(new Set(), c), { error: 'open' });
  assert.deepEqual(fillCells(ring(40), [2048 + 40, 2048]), { error: 'painted' });
  assert.ok(full.every((k) => { const [i, j] = k.split(',').map(Number); return Math.hypot(i - 2048, j - 2048) < 41; }), 'nothing leaks out');
});

test('smaller cells cover the same area', () => {
  const cells = ring(20, 0, 3);
  near(areaKm2(cellsToMP(cells, Z)), areaKm2(cellsToMP(splitCells(cells), Z / 2)));
});

test('area on the sphere', () => {
  near(areaKm2([box(0, 0, 1)]), 12364, 1e-3);        // one degree at the equator
  near(areaKm2([box(20, 60, 1)]), 6088, 5e-3);       // and far north
  near(areaKm2([box(-180, -90, 360, 180)]), 510065622, 1e-3); // the whole Earth
});
