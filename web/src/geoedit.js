// Cutting districts with a hand-drawn polygon.
// The drawn area becomes a new region. What is left of each district it crosses stays that district;
// leftover scraps that are too small join the neighbouring district they share the longest edge with.
import pc from 'polygon-clipping';

const geoCache = {};

/** Exact district shapes of one region at the start of the wipe (data/geo/<region>.json; "_<ISO>" = no region). */
export function loadRegionGeo(key) {
  const safe = [...key].map((ch) => (/[A-Za-z0-9_-]/.test(ch) ? ch : '_')).join('');
  geoCache[key] ??= fetch(`${import.meta.env.BASE_URL}data/geo/${safe}.json`)
    .then((r) => (r.ok ? r.json() : { features: [] }))
    .catch(() => ({ features: [] }));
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

/** Area in km² (good enough for comparing pieces). */
export function areaKm2(mp) {
  let total = 0;
  for (const poly of mp) {
    poly.forEach((ring, i) => {
      let a = 0;
      const k = Math.cos((ring[0][1] * Math.PI) / 180);
      for (let j = 0; j < ring.length - 1; j++) a += ring[j][0] * ring[j + 1][1] - ring[j + 1][0] * ring[j][1];
      total += (i === 0 ? 1 : -1) * Math.abs(a / 2) * k * 111.32 * 111.32;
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
export function cutWithPolygon(drawn, items, { minShare = 0.3, minKm2 = 15, maxScrapKm2 = 600 } = {}) {
  const D = [drawn.coordinates];
  const db = bbox(D);
  const pieces = [];
  const changed = new Map(); // key -> mp | null
  const cur = new Map(items.map((it) => [it.key, it]));
  const scraps = [];

  for (const it of items) {
    if (!hit(bbox(it.mp), db)) continue;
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

  // scraps join the neighbour with the longest shared edge (the new region only if nothing else touches)
  for (const s of scraps) {
    const sb = bbox(s.mp);
    let best = null, bestN = 0;
    for (const [key, it] of cur) {
      if (!it.mp.length || !hit(bbox(it.mp), sb, 1e-3)) continue;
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
  return {
    piece,
    changes: [...changed].map(([key, mp]) => ({ key, kind: cur.get(key).kind, mp })),
  };
}

export { toMP, fromMP, bbox, hit };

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
