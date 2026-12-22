// Everything about how the map looks: base map clean-up, sector colours, occupation hatching.

export const BASEMAP_URL = 'https://tiles.openfreemap.org/styles/positron';
// Open elevation tiles (Mapzen/AWS Terrain Tiles) for the relief shading.
export const DEM_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

const NO_OWNER = '#cfcfcf';
// Sea colour of the server's previous map
export const WATER = '#4f78b3';
// Sentinel-2 cloudless 2016 by EOX (CC BY 4.0). The newer years are for non-commercial use only.
export const SATELLITE_TILES = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg';
export const SATELLITE_ATTRIBUTION =
  '<a href="https://s2maps.eu" target="_blank">Sentinel-2 cloudless</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 &amp; 2017)';

/** Map types: how strongly the country colours cover what is underneath. */
export const MAP_TYPES = {
  political: { fill: 1, relief: 0.25, satellite: false },
  relief: { fill: 0.72, relief: 0.8, satellite: false },
  satellite: { fill: 0.3, relief: 0, satellite: true },
};

export function applyMapType(map, type) {
  const t = MAP_TYPES[type] ?? MAP_TYPES.political;
  if (map.getLayer('satellite')) map.setLayoutProperty('satellite', 'visibility', t.satellite ? 'visible' : 'none');
  map.setPaintProperty('sectors-fill', 'fill-opacity', t.fill);
  // the country layer under the districts only fills tiny gaps; with see-through fills it would darken the map
  if (map.getLayer('countries-fill')) map.setPaintProperty('countries-fill', 'fill-opacity', t.fill >= 1 ? 1 : 0);
  map.setPaintProperty('sectors-occupied', 'fill-opacity', Math.min(1, t.fill + 0.2));
  for (const id of ['custom-fill', 'shapes-fill']) if (map.getLayer(id)) map.setPaintProperty(id, 'fill-opacity', t.fill);
  for (const id of ['custom-occupied', 'shapes-occupied']) {
    if (map.getLayer(id)) map.setPaintProperty(id, 'fill-opacity', Math.min(1, t.fill + 0.2));
  }
  // seam lines in the fill colour only make sense while fills are opaque
  for (const id of ['custom-edge', 'shapes-edge']) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', t.fill >= 1 ? 'visible' : 'none');
  }
  if (map.getLayer('relief')) map.setPaintProperty('relief', 'hillshade-exaggeration', t.relief);
  if (map.getLayer('water-over')) map.setLayoutProperty('water-over', 'visibility', t.satellite ? 'none' : 'visible');
}

/** Loads the base map and removes real-world borders and country/state names. */
export async function loadBaseStyle(lang) {
  let style;
  try {
    const res = await fetch(BASEMAP_URL);
    if (!res.ok) throw new Error(res.statusText);
    style = await res.json();
  } catch (e) {
    console.warn('Base map unavailable, using a plain background', e);
    style = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#b8d4e3' } }] };
  }
  style.layers = style.layers.filter((l) => {
    if (l['source-layer'] === 'boundary') return false;
    if (l['source-layer'] === 'place' && l.type === 'symbol') {
      const f = JSON.stringify(l.filter ?? '');
      if (/country|state|continent|province/.test(f)) return false;
    }
    return true;
  });
  setLabelLanguage(style.layers, lang);
  style.glyphs ??= 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
  return style;
}

export function setLabelLanguage(layers, lang, map) {
  const field = ['coalesce', ['get', `name:${lang}`], ['get', 'name:latin'], ['get', 'name']];
  for (const l of layers) {
    if (l.type !== 'symbol' || !l.layout?.['text-field'] || l.source !== 'openmaptiles') continue;
    if (map) map.setLayoutProperty(l.id, 'text-field', field);
    else l.layout['text-field'] = field;
  }
}

/** match expression: sector id -> value, grouped by value. Falls back to `fallback`. */
function sidMatch(overrides, key, fallback, prop = 'sid') {
  const groups = {};
  for (const o of overrides) (groups[o[key]] ??= []).push(o.sid);
  const entries = Object.entries(groups);
  if (!entries.length) return fallback;
  return ['match', ['get', prop], ...entries.flatMap(([v, sids]) => [sids, v]), fallback];
}

/**
 * Country borders follow ownership: an edge between two districts is drawn when their current
 * owners differ (a coast has no district on side b, so it is always drawn).
 */
export function borderFilter(overrides, hidden) {
  const ownerA = sidMatch(overrides, 'owner', ['get', 'ia'], 'a');
  const ownerB = sidMatch(overrides, 'owner', ['get', 'ib'], 'b');
  // Edges of reshaped districts stay: where a district was cut, the hand-drawn region on top covers the old line.
  void hidden;
  return ['all', ['!=', ownerA, ownerB]];
}

export function ownerExpr(overrides) {
  return sidMatch(overrides, 'owner', ['get', 'iso']);
}

export function controllerExpr(overrides) {
  return sidMatch(overrides, 'controller', ['get', 'iso']);
}

function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.max(0, Math.min(255, Math.round(v + amount * (amount > 0 ? 255 - v : v))));
  const r = ch(n >> 16), g = ch((n >> 8) & 255), b = ch(n & 255);
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
}

/** Final colour of each country: puppets get a lighter shade of their overlord, alliance filter greys out others. */
export function countryColors(countries, allianceMembers) {
  const out = {};
  for (const c of Object.values(countries)) {
    let color = c.color;
    const lord = c.overlord && countries[c.overlord];
    if (lord) color = shade(lord.color, 0.3);
    if (allianceMembers && !allianceMembers.has(c.code) && !(c.overlord && allianceMembers.has(c.overlord))) color = '#e4e4e4';
    out[c.code] = color;
  }
  return out;
}

export function colorExpr(owner, colors) {
  const pairs = Object.entries(colors).flat();
  return pairs.length ? ['match', owner, ...pairs, NO_OWNER] : NO_OWNER;
}

/** Diagonal stripes in the controller's colour, drawn over the owner's colour. */
export function hatchImage(color) {
  const size = 16;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.strokeStyle = color;
  ctx.lineWidth = 5;
  ctx.beginPath();
  for (let i = -size; i <= size * 2; i += 8) {
    ctx.moveTo(i, size);
    ctx.lineTo(i + size, 0);
  }
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

export function sectorLayers(owner, controller, colors) {
  return [
    {
      // Zoomed out, districts smaller than a few pixels are left out of the tiles (pipeline/lod.py):
      // the whole country is drawn under them in its starting colour, so there are no holes.
      id: 'countries-fill',
      type: 'fill',
      source: 'politds',
      'source-layer': 'countries',
      maxzoom: 9,
      paint: { 'fill-color': colorExpr(['get', 'iso'], colors), 'fill-opacity': 1 },
    },
    {
      id: 'sectors-fill',
      type: 'fill',
      source: 'politds',
      'source-layer': 'sectors',
      paint: {
        'fill-color': colorExpr(owner, colors),
        'fill-opacity': 1,
      },
    },
    {
      id: 'sectors-occupied',
      type: 'fill',
      source: 'politds',
      'source-layer': 'sectors',
      filter: ['!=', owner, controller],
      paint: { 'fill-pattern': ['concat', 'hatch-', controller] },
    },
    {
      id: 'sectors-line',
      type: 'line',
      source: 'politds',
      'source-layer': 'sectors',
      minzoom: 5,
      paint: { 'line-color': '#1b1b1b', 'line-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0.12, 8, 0.35], 'line-width': 0.5 },
    },
    {
      id: 'regions-line',
      type: 'line',
      source: 'politds',
      'source-layer': 'regions',
      minzoom: 3,
      paint: { 'line-color': '#1b1b1b', 'line-opacity': ['interpolate', ['linear'], ['zoom'], 3, 0.2, 6, 0.5], 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.4, 8, 1.2] },
    },
    {
      id: 'countries-line',
      type: 'line',
      source: 'politds',
      'source-layer': 'edges',
      filter: ['!=', ['get', 'ia'], ['get', 'ib']],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': '#111111', 'line-opacity': 0.85, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.5, 6, 1.8] },
    },
    {
      id: 'sectors-selected',
      type: 'line',
      source: 'politds',
      'source-layer': 'sectors',
      paint: {
        'line-color': ['case', ['boolean', ['feature-state', 'picked'], false], '#ffd400', '#111'],
        'line-width': ['case', ['boolean', ['feature-state', 'picked'], false], 2.2,
          ['boolean', ['feature-state', 'selected'], false], 2.5, 0],
      },
    },
  ];
}

export function labelsGeoJSON(countries, lang) {
  return {
    type: 'FeatureCollection',
    features: Object.values(countries)
      .filter((c) => c.label && c.label[0] != null)
      .map((c) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: c.label },
        properties: { code: c.code, name: (lang === 'en' ? c.name_en : c.name_uk) || c.code },
      })),
  };
}

export const labelLayer = {
  id: 'country-labels',
  type: 'symbol',
  source: 'country-labels',
  maxzoom: 7,
  layout: {
    'text-field': ['get', 'name'],
    'text-font': ['Noto Sans Bold'],
    'text-size': ['interpolate', ['linear'], ['zoom'], 1, 9, 5, 15],
    'text-transform': 'uppercase',
    'text-letter-spacing': 0.06,
    'text-max-width': 8,
  },
  paint: { 'text-color': '#1d1d1d', 'text-halo-color': 'rgba(255,255,255,0.85)', 'text-halo-width': 1.4 },
};
