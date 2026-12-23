// Cutting districts with a hand-drawn polygon.
// The drawn area becomes a new region. What is left of each district it crosses stays that district;
// leftover scraps that are too small join the neighbouring district they share the longest edge with.
import pc from 'polygon-clipping';

const geoCache = {};

/** Exact district shapes of one region at the start of the wipe (data/geo/<region>.json; "_<ISO>" = no region). */
export function loadRegionGeo(key) {
  const safe = [...key].map((ch) => (/[A-Za-z0-9_-]/.test(ch) ? ch : '_')).join('');
  geoCache[key] ??= fetch(`${import.meta.env.BASE_URL}data/geo/${safe}.json`)
    .then((r) => {
      if (r.ok) return r.json();
      if (r.status === 404) return { features: [] }; // no such region
      throw new Error(`HTTP ${r.status}`);
    })
    .catch(() => {
      // not «no districts»: saving a drawing without them would leave them uncut under it
      delete geoCache[key];
      throw new Error('Не вдалося завантажити межі районів. Перевір інтернет і спробуй ще раз.');
    });
  return geoCache[key];
}

const toMP = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);
const fromMP = (mp) => (mp.length === 1 ? { type: 'Polygon', coordinates: mp[0] } : { type: 'MultiPolygon', coordinates: mp });

function bbox(mp) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of mp) for (const [x, y] of poly[0]) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}
const hit = (a, b, m = 0) => a[0] - m <= b[2] && b[0] - m <= a[2] && a[1] - m <= b[3] && b[1] - m <= a[3];

/** Does the drawing cover any part of this land? */
export function overlaps(drawn, mp) {
  const D = drawn.type === 'MultiPolygon' ? drawn.coordinates : [drawn.coordinates];
  return hit(bbox(D), bbox(mp)) && pc.intersection(D, mp).length > 0;
}

const SIN = (lat) => Math.sin((lat * Math.PI) / 180);
/** Area in km² on the sphere (longitude x sine of latitude keeps areas exact, also for pieces of any size). */
export function areaKm2(mp) {
  let total = 0;
  for (const poly of mp) {
    poly.forEach((ring, i) => {
      let a = 0;
      const [x0] = ring[0], s0 = SIN(ring[0][1]);
      for (let j = 0; j < ring.length - 1; j++) {
        a += (ring[j][0] - x0) * (SIN(ring[j + 1][1]) - s0) - (ring[j + 1][0] - x0) * (SIN(ring[j][1]) - s0);
      }
      total += (i === 0 ? 1 : -1) * Math.abs(a / 2) * (Math.PI / 180) * 6371.0088 ** 2;
    });
  }
  return total;
}

function segDist2(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = dx || dy ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))) : 0;
  const x = a[0] + t * dx - p[0], y = a[1] + t * dy - p[1];
  return x * x + y * y;
}

/** Points spread evenly along the outer ring (about 300 of them). */
function samplesOf(ring) {
  let per = 0;
  for (let i = 0; i < ring.length - 1; i++) per += Math.hypot(ring[i + 1][0] - ring[i][0], ring[i + 1][1] - ring[i][1]);
  const step = per / 300 || 1;
  const out = [];
  let carry = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    for (let d = carry; d < len; d += step) out.push([ax + ((bx - ax) * d) / len, ay + ((by - ay) * d) / len]);
    carry = (carry - len) % step;
    if (carry < 0) carry += step;
  }
  return out;
}

/** How much of the scrap's outline runs along this neighbour (number of sample points next to it). */
function sharedEdge(scrap, neighbourMP) {
  const eps2 = 3e-4 * 3e-4;
  let n = 0;
  for (const p of samplesOf(scrap[0])) {
    outer: for (const poly of neighbourMP) {
      for (const ring of poly) {
        for (let j = 0; j < ring.length - 1; j++) {
          if (segDist2(p, ring[j], ring[j + 1]) < eps2) { n++; break outer; }
        }
      }
    }
  }
  return n;
}

/**
 * items: [{ key, kind: 'sector'|'custom', mp, owner }] - every district near the drawing, current shapes.
 * Returns { piece: MultiPolygon | null, changes: [{ key, kind, mp | null }] }.
 */
/**
 * protect(it): land that must not go into the new region - the own territory of the country that takes it
 * (a curator's drawing that runs over the occupier's own border is cut along that border). Leftover bits
 * between the drawing and such a border go to the new region, so it reaches the border exactly.
 * keepShape(it): protected land where only bits squeezed in between are taken, so that the drawn line stays
 * as it is where it leaves an older drawn region.
 */
export function cutWithPolygon(drawn, items, { minShare = 0.3, minKm2 = 15, maxScrapKm2 = 600, protect = () => false, keepShape = () => false } = {}) {
  const D = drawn.type === 'MultiPolygon' ? drawn.coordinates : [drawn.coordinates];
  const db = bbox(D);
  const pieces = [];
  const changed = new Map(); // key -> mp | null
  const cur = new Map(items.map((it) => [it.key, it]));
  const scraps = [];
  const guarded = items.filter((it) => protect(it) && it.mp.length);

  for (const it of items) {
    if (!hit(bbox(it.mp), db)) continue;
    if (protect(it)) continue; // stays as it is: the drawing stops at this border
    const inside = pc.intersection(it.mp, D);
    if (!inside.length) continue;
    pieces.push(inside);
    const outside = pc.difference(it.mp, D);
    const total = areaKm2(it.mp);
    const big = [], small = [];
    for (const poly of outside) {
      // a leftover is "too small" if it is a minor part of the district and not large in itself
      const a = areaKm2([poly]);
      (a < minShare * total && a < maxScrapKm2) || a < minKm2 ? small.push(poly) : big.push(poly);
    }
    const mp = big.length ? big : null;
    changed.set(it.key, mp);
    cur.set(it.key, { ...it, mp: mp ?? [] });
    for (const s of small) scraps.push({ from: it.key, mp: [s] });
  }
  if (!pieces.length) return { piece: null, changes: [] };
  let piece = pc.union(...pieces);

  // scraps join the neighbour with the longest shared edge (the new region only if nothing else touches);
  // a scrap squeezed between the new region and a protected border always goes to the new region
  for (const s of scraps) {
    const sb = bbox(s.mp);
    const near = guarded.filter((g) => hit(bbox(g.mp), sb, 1e-3));
    const atPiece = near.length ? sharedEdge(s.mp[0], piece) : 0;
    const atBorder = near.some((g) => !keepShape(g) && sharedEdge(s.mp[0], g.mp) > 0)
      || (atPiece > 0 && atPiece + near.reduce((n, g) => n + sharedEdge(s.mp[0], g.mp), 0) >= 0.8 * samplesOf(s.mp[0][0]).length);
    if (atBorder && atPiece > 0) { piece = pc.union(piece, s.mp); continue; }
    let best = null, bestN = 0;
    for (const [key, it] of cur) {
      if (!it.mp.length || protect(it) || !hit(bbox(it.mp), sb, 1e-3)) continue;
      const n = sharedEdge(s.mp[0], it.mp);
      if (n > bestN) { best = key; bestN = n; }
    }
    if (best) {
      const it = cur.get(best);
      const mp = pc.union(it.mp, s.mp);
      cur.set(best, { ...it, mp });
      changed.set(best, mp);
    } else {
      piece = pc.union(piece, s.mp);
    }
  }
  piece = closeSlits(piece, D, guarded.filter((g) => hit(bbox(g.mp), db)).map((g) => g.mp));
  return {
    piece,
    changes: [...changed].map(([key, mp]) => ({ key, kind: cur.get(key).kind, mp })),
  };
}

/**
 * Districts of different regions do not meet exactly, so the new region gets hair-thin slits along the old
 * borders. A gap inside the drawing that has the new region on nearly all sides is filled; the sea along a
 * coast has the edge of the drawing on one side and stays out, and so do lakes.
 */
function closeSlits(piece, D, blocked) {
  try {
    const slits = pc.difference(D, piece, ...blocked).filter((poly) => {
      const ring = poly[0];
      let per = 0;
      const k = Math.cos((ring[0][1] * Math.PI) / 180);
      for (let i = 1; i < ring.length; i++) per += Math.hypot((ring[i][0] - ring[i - 1][0]) * k, ring[i][1] - ring[i - 1][1]) * 111.32;
      if (!per || (2 * areaKm2([poly])) / per > 1.5) return false; // wider than about 1.5 km: not a slit
      return sharedEdge(poly, piece) >= 0.8 * samplesOf(ring).length;
    });
    return slits.length ? pc.union(piece, ...slits.map((x) => [x])) : piece;
  } catch {
    return piece; // the slits are only a blemish
  }
}

export { toMP, fromMP, bbox, hit };

// ---------- Brush: square «pixels» on a grid in map (Web Mercator) units, so they look square on screen ----------

const mercX = (lng) => (lng + 180) / 360;
const mercY = (lat) => {
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const lngOf = (x) => x * 360 - 180;
const latOf = (y) => (360 / Math.PI) * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - 90;

/** Grid cell under a point; size is the cell side in Mercator units (the world is 1 unit wide). */
export function cellAt([lng, lat], size) {
  return [Math.floor(mercX(lng) / size), Math.floor(mercY(lat) / size)];
}

/** Calls visit(i, j) for the cells of a round brush, `width` cells wide, moved from a to b without gaps. */
export function stampAlong(a, b, size, width, visit) {
  const [x0, y0] = [mercX(a[0]) / size, mercY(a[1]) / size];
  const [x1, y1] = [mercX(b[0]) / size, mercY(b[1]) / size];
  const r = width / 2;
  const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(0.5, r / 3)));
  for (let k = 0; k <= n; k++) {
    const x = x0 + ((x1 - x0) * k) / n, y = y0 + ((y1 - y0) * k) / n;
    visit(Math.floor(x), Math.floor(y));
    if (width <= 1) continue;
    for (let j = Math.floor(y - r); j <= y + r; j++) {
      const half = r * r - (j + 0.5 - y) ** 2;
      if (half <= 0) continue;
      const w = Math.sqrt(half);
      for (let i = Math.ceil(x - w - 0.5); i + 0.5 <= x + w; i++) visit(i, j);
    }
  }
}

/** The same painted area on a grid with cells half the size. */
export function splitCells(cells) {
  const out = new Set();
  for (const key of cells) {
    const [i, j] = key.split(',').map(Number);
    out.add(`${2 * i},${2 * j}`).add(`${2 * i + 1},${2 * j}`).add(`${2 * i},${2 * j + 1}`).add(`${2 * i + 1},${2 * j + 1}`);
  }
  return out;
}

/**
 * Paint bucket: the empty cells around `at` that the painted outline closes in.
 * An outline that almost meets is accepted too: gaps up to about 2 * maxGap cells are bridged.
 * Returns an array of "i,j", or { error: 'painted' | 'open' | 'big' }.
 */
export function fillCells(cells, [ci, cj], { maxGap = 4, maxArea = 3e6 } = {}) {
  if (cells.has(`${ci},${cj}`)) return { error: 'painted' };
  let i0 = Infinity, j0 = Infinity, i1 = -Infinity, j1 = -Infinity;
  const pts = [];
  for (const key of cells) {
    const [i, j] = key.split(',').map(Number);
    pts.push([i, j]);
    if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j;
  }
  if (!pts.length || ci < i0 || ci > i1 || cj < j0 || cj > j1) return { error: 'open' };
  const m = maxGap + 1; // empty frame around the drawing: reaching it means the outline is open
  const w = i1 - i0 + 1 + 2 * m, h = j1 - j0 + 1 + 2 * m;
  if (w * h > maxArea) return { error: 'big' };
  const at = (i, j) => (j - j0 + m) * w + (i - i0 + m);
  const paint = new Uint8Array(w * h);
  for (const [i, j] of pts) paint[at(i, j)] = 1;
  const seed = at(ci, cj);
  const queue = new Int32Array(w * h);
  let wall = paint;
  for (let gap = 0; gap <= maxGap; gap++) {
    if (gap) { // thicken the outline by one cell
      const next = wall.slice();
      for (let k = w; k < w * h - w; k++) if (wall[k]) next[k - 1] = next[k + 1] = next[k - w] = next[k + w] = 1;
      wall = next;
      if (wall[seed]) break;
    }
    const seen = new Uint8Array(w * h);
    let head = 0, tail = 0, open = false;
    queue[tail++] = seed; seen[seed] = 1;
    while (head < tail && !open) {
      const k = queue[head++], x = k % w;
      if (x === 0 || x === w - 1 || k < w || k >= w * h - w) { open = true; break; }
      for (const n of [k - 1, k + 1, k - w, k + w]) if (!seen[n] && !wall[n]) { seen[n] = 1; queue[tail++] = n; }
    }
    if (open) continue;
    // grow back by as much as the outline was thickened, up to the real paint
    for (let step = 0, from = 0; step < gap; step++) {
      const to = tail;
      for (; from < to; from++) {
        const k = queue[from];
        for (const n of [k - 1, k + 1, k - w, k + w]) if (!seen[n] && !paint[n]) { seen[n] = 1; queue[tail++] = n; }
      }
    }
    const out = [];
    for (let q = 0; q < tail; q++) out.push(`${(queue[q] % w) + i0 - m},${Math.floor(queue[q] / w) + j0 - m}`);
    return out;
  }
  return { error: 'open' };
}

/** Cells (Set of "i,j") as rectangles: one per row run, which keeps the drawing and the merge fast. */
export function cellRects(cells, size) {
  const rows = new Map();
  for (const key of cells) {
    const [i, j] = key.split(',').map(Number);
    if (!rows.has(j)) rows.set(j, []);
    rows.get(j).push(i);
  }
  const rects = [];
  for (const [j, list] of rows) {
    list.sort((a, b) => a - b);
    let start = list[0], prev = list[0];
    const flush = () => {
      const w = lngOf(start * size), e = lngOf((prev + 1) * size);
      const n = latOf(j * size), sth = latOf((j + 1) * size);
      rects.push([[[w, sth], [e, sth], [e, n], [w, n], [w, sth]]]);
    };
    for (const i of list.slice(1)) {
      if (i === prev + 1) { prev = i; continue; }
      flush(); start = prev = i;
    }
    flush();
  }
  return rects; // each is a Polygon's coordinates
}

/** The painted area as one MultiPolygon (pixel-shaped edges). */
export function cellsToMP(cells, size) {
  const rects = cellRects(cells, size);
  if (!rects.length) return [];
  // merge in groups: polygon-clipping is much faster on many small unions than on one huge one
  let parts = rects.map((r) => [r]);
  while (parts.length > 1) {
    const next = [];
    for (let k = 0; k < parts.length; k += 16) next.push(pc.union(...parts.slice(k, k + 16)));
    parts = next;
  }
  return parts[0];
}

// ---------- Getting the ordinary districts back ----------

/**
 * Puts the districts cut by hand-drawn regions back together, whole, as they were at the start of the wipe.
 * Each district goes to the country that holds most of its area now. Hand-drawn regions lose the restored
 * districts; whatever is left of them stays (or is removed if it is only a sliver).
 *   districts: [{ sid, orig: MultiPolygon, shape: MultiPolygon | null, owner, controller }] - the cut districts
 *   custom:    [{ id, mp, owner, controller }] - hand-drawn regions that may cover them
 * Returns { sectors: [{ sid, owner, controller }], customChanges: [{ id, mp | null }] }.
 */
export function restorePlan(districts, custom, { minKm2 = 15, focus = null } = {}) {
  const sectors = [];
  const restored = [];
  const focusPieces = focus ? custom.filter((c) => focus.has(c.id)) : null;
  for (const d of districts) {
    // only districts that one of the chosen regions really covers (not just its bounding box)
    if (focusPieces && !focusPieces.some((c) => hit(bbox(c.mp), bbox(d.orig)) && pc.intersection(c.mp, d.orig).length)) continue;
    const share = new Map(); // "owner|controller" -> km²
    const add = (owner, controller, a) => {
      if (a <= 0) return;
      const k = `${owner}|${controller}`;
      share.set(k, (share.get(k) ?? 0) + a);
    };
    if (d.shape?.length) add(d.owner, d.controller, areaKm2(d.shape));
    const db = bbox(d.orig);
    for (const c of custom) {
      if (!hit(bbox(c.mp), db)) continue;
      const inter = pc.intersection(c.mp, d.orig);
      if (inter.length) add(c.owner, c.controller, areaKm2(inter));
    }
    let best = null, bestA = -1;
    for (const [k, a] of share) if (a > bestA) { best = k; bestA = a; }
    const [owner, controller] = best ? best.split('|') : [d.owner, d.controller];
    sectors.push({ sid: d.sid, owner, controller });
    restored.push(d.orig);
  }
  const customChanges = [];
  if (restored.length) {
    const rb = restored.map(bbox);
    for (const c of custom) {
      const cb = bbox(c.mp);
      const touching = restored.filter((_, k) => hit(rb[k], cb));
      if (!touching.length) continue;
      const left = pc.difference(c.mp, ...touching).filter((poly) => areaKm2([poly]) >= minKm2);
      if (left.length && Math.abs(areaKm2(left) - areaKm2(c.mp)) < 0.5) continue; // not really touched
      customChanges.push({ id: c.id, mp: left.length ? left : null });
    }
  }
  return { sectors, customChanges };
}

/** Outlines of all hand-drawn regions of each owner merged together, as lines (their outer border). */
export function ownerOutlines(custom) {
  const byOwner = {};
  for (const c of custom) if (c.geometry) (byOwner[c.owner] ??= []).push(toMP(c.geometry));
  const features = [];
  for (const [owner, list] of Object.entries(byOwner)) {
    let merged;
    try {
      merged = list.length > 1 ? pc.union(...list) : list[0];
    } catch {
      merged = list.flat(); // fall back to each region's own outline
    }
    // pin-holes left where neighbouring regions do not quite touch are not borders
    const rings = merged.flatMap((poly) => poly.filter((ring, i) => i === 0 || Math.abs(ringArea(ring)) > 2e-6));
    features.push({ type: 'Feature', properties: { owner }, geometry: { type: 'MultiLineString', coordinates: rings } });
  }
  return { type: 'FeatureCollection', features };
}

function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return a / 2;
}
