// The map from far away. The tiles leave small districts out there (pipeline/lod.py), and the whole country is drawn
// under them in one colour. That is right only while the country is in one piece: here is what else has to be drawn.

/**
 * Which colour the whole country gets, and where that is not enough.
 * counts: { country at the start: how many districts }, overrides: [{ sid, owner, controller, orig }]
 * -> { main: { country at the start: who owns most of it now }, mixed: [countries with districts of somebody else too] }
 */
export function farPlan({ counts, overrides = [] }) {
  const changed = {};
  for (const o of overrides) (changed[o.orig ?? o.owner] ??= []).push(o);
  const main = {};
  const mixed = [];
  for (const [iso, list] of Object.entries(changed)) {
    const has = {};
    for (const o of list) has[o.owner] = (has[o.owner] ?? 0) + 1;
    has[iso] = (has[iso] ?? 0) + Math.max(0, (counts?.[iso] ?? Infinity) - list.length); // the rest never changed
    let best = iso;
    for (const [owner, n] of Object.entries(has)) if (n > has[best]) best = owner;
    if (best !== iso) main[iso] = best;
    if (list.some((o) => o.controller !== o.owner) || Object.entries(has).some(([owner, n]) => owner !== best && n > 0)) mixed.push(iso);
  }
  return { main, mixed: mixed.sort() };
}

/** A file made by tools/build_far.py -> { district id: MultiPolygon coordinates } */
export function unpack(data) {
  return Object.fromEntries(Object.entries(data).map(([sid, polygons]) => [sid, polygons.map((rings) => rings.map((flat) => {
    const ring = [];
    let x = 0, y = 0;
    for (let i = 0; i < flat.length; i += 2) { x += flat[i]; y += flat[i + 1]; ring.push([x / 500, y / 500]); }
    return ring;
  }))]));
}

/** The districts whose colour (or stripes) differs from the colour of the whole country. shapes: { iso: unpacked file } */
export function farFeatures(shapes, main, overrideBySid) {
  const out = [];
  for (const [iso, districts] of Object.entries(shapes)) {
    for (const [sid, coordinates] of Object.entries(districts)) {
      const owner = overrideBySid[sid]?.owner ?? iso;
      const controller = overrideBySid[sid]?.controller ?? owner;
      if (owner === (main[iso] ?? iso) && controller === owner) continue;
      out.push({ type: 'Feature', geometry: { type: 'MultiPolygon', coordinates }, properties: { owner, controller } });
    }
  }
  return out;
}

const files = new Map();
/** The rough districts of a country; {} when there is no such file or no connection (tried again next time). */
export function loadFar(iso) {
  if (!files.has(iso)) {
    files.set(iso, fetch(`${import.meta.env.BASE_URL}data/far/${iso}.json`)
      .then((r) => { if (r.status === 404) return {}; if (!r.ok) throw new Error(`far/${iso}: ${r.status}`); return r.json(); })
      .then(unpack)
      .catch((e) => { files.delete(iso); console.warn(e); return {}; }));
  }
  return files.get(iso);
}
