// Selecting many districts at once: by a box, a region, a country. No map, no React: easy to test.
// The list (data/districts.json, tools/build_districts.py) has every district, while the map leaves small ones out
// when it is zoomed out: selecting by what is drawn would miss them.

/** { byId: Map(sid -> district), byRegion: { rid: [district] }, all: [district] }; district: { sid, name, rid, iso, at } */
export function indexDistricts(data) {
  const byId = new Map();
  const byRegion = {};
  for (const [iso, regions] of Object.entries(data)) {
    for (const [rid, rows] of Object.entries(regions)) {
      for (const [sid, name, lng, lat] of rows) {
        const d = { sid, name, rid: rid || null, iso, at: [lng, lat] };
        byId.set(sid, d);
        if (rid) (byRegion[rid] ??= []).push(d);
      }
    }
  }
  return { byId, byRegion, all: [...byId.values()] };
}

const partsOf = (g) => (g?.type === 'MultiPolygon' ? g.coordinates : g?.type === 'Polygon' ? [g.coordinates] : []);

/** The middle of the box around the largest part of a shape. */
export function middle(geometry) {
  let best = null, size = -1;
  for (const [ring] of partsOf(geometry)) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of ring) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const a = (x1 - x0) * (y1 - y0);
    if (a > size) { size = a; best = [(x0 + x1) / 2, (y0 + y1) / 2]; }
  }
  return best;
}

/** What can be selected now: districts that drawings did not swallow, and hand-drawn regions. */
function* selectable(index, { shapes = {}, custom = [] }) {
  for (const d of index.all) {
    const cut = shapes[d.sid];
    if (cut && !cut.geometry) continue;
    yield cut ? { ...d, overlay: true } : d;
  }
  for (const c of custom) yield { sid: String(c.id), name: c.name ?? 'Нова територія', iso: c.owner, rid: null, overlay: true, at: middle(c.geometry), owner: c.owner };
}

/** box: [west, south, east, north] as the map gives it (beyond ±180 when the world is scrolled around). */
export function inBox(index, [w, s, e, n], state) {
  const out = [];
  for (const d of selectable(index, state)) {
    if (!d.at || d.at[1] < s || d.at[1] > n) continue;
    const x = d.at[0] + 360 * Math.ceil((w - d.at[0]) / 360); // the first copy of the point east of the box's west edge
    if (x <= e) out.push(d);
  }
  return out;
}

export function ofRegion(index, rid, state) {
  const ids = new Set((index.byRegion[rid] ?? []).map((d) => d.sid));
  return [...selectable({ all: index.byRegion[rid] ?? [] }, { shapes: state.shapes })].filter((d) => ids.has(d.sid));
}

/** Everything a country owns now (also what others occupy). overrides: { sid: { owner } } */
export function ofCountry(index, code, state, overrides) {
  return [...selectable(index, state)].filter((d) => (d.owner ?? overrides[d.sid]?.owner ?? d.iso) === code);
}

export function bySids(index, sids, state) {
  const want = new Set(sids.map(String));
  return [...selectable(index, state)].filter((d) => want.has(d.sid));
}

/** Clicking or boxing what is already selected takes it out again. */
export const allPicked = (list, picked) => list.length > 0 && list.every((d) => picked.has(d.sid));

/** [[west, south], [east, north]] around the points; the short way round over the 180° line. */
export function boundsOf(points) {
  if (!points.length) return null;
  const xs = points.map((p) => p[0]).sort((a, b) => a - b);
  const ys = points.map((p) => p[1]);
  // the widest gap without points stays outside
  let west = 0, gap = xs[0] + 360 - xs[xs.length - 1];
  for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > gap) { gap = xs[i] - xs[i - 1]; west = i; }
  const e = west === 0 ? xs[xs.length - 1] : xs[west - 1] + 360;
  return [[xs[west], Math.min(...ys)], [e, Math.max(...ys)]];
}

/** The selection in a few lines: [{ owner, controller, items }], the biggest first. */
export function groupPicked(info) {
  const groups = new Map();
  for (const p of info) {
    const key = `${p.owner}|${p.controller}`;
    if (!groups.has(key)) groups.set(key, { key, owner: p.owner, controller: p.controller, items: [] });
    groups.get(key).items.push(p);
  }
  return [...groups.values()].sort((a, b) => b.items.length - a.items.length || a.key.localeCompare(b.key));
}

/** What an action really changes: districts that already are like that are left alone. */
export function planMove(mode, info, target) {
  const want = (p) => (mode === 'transfer' ? { owner: target, controller: target }
    : mode === 'occupy' ? { owner: p.owner, controller: target } : { owner: p.owner, controller: p.owner });
  return info.map((p) => ({ sid: p.sid, ...want(p), prev: { owner: p.owner, controller: p.controller }, orig: String(p.sid).startsWith('c') ? undefined : p.iso }))
    .filter((c) => c.owner !== c.prev.owner || c.controller !== c.prev.controller);
}

/** How many districts and drawn regions each country owns now. */
export function landCount({ counts, overrides = [], custom = [] }) {
  const n = { ...(counts ?? {}) };
  for (const o of overrides) {
    const orig = o.orig ?? o.owner;
    if (o.owner !== orig) { n[orig] = (n[orig] ?? 0) - 1; n[o.owner] = (n[o.owner] ?? 0) + 1; }
  }
  for (const c of custom) n[c.owner] = (n[c.owner] ?? 0) + 1;
  return n;
}

/** Last used countries, the newest first. */
export const addRecent = (list, code, max = 6) => [code, ...list.filter((c) => c !== code)].slice(0, max);
