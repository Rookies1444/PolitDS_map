import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { createTileLoader } from './tiles.js';
import { exportMapImage } from './exportImage.js';
import { STRINGS, loadLang, saveLang } from './i18n.js';
import { loadState, subscribe } from './state.js';
import {
  DEM_TILES, WATER, LAND, SATELLITE_TILES, SATELLITE_ATTRIBUTION, OVER_OPACITY, applyMapType, loadBaseStyle, setLabelLanguage,
  ownerExpr, controllerExpr, countryColors, colorExpr, hatchImage, sectorLayers, labelsGeoJSON, labelLayer,
  borderFilter,
} from './mapStyle.js';
import InfoPanel from './InfoPanel.jsx';
import Support from './Support.jsx';
import { AskHost, CountryPicker, Icon, countryName } from './ui.jsx';
import { loadRegionGeo, cutWithPolygon, overlaps, toMP, fromMP, bbox, hit, ownerOutlines, cellAt, stampAlong, splitCells, fillCells, cellRects, cellsToMP, restorePlan } from './geoedit.js';
import { indexDistricts, inBox, ofRegion, ofCountry, bySids, allPicked, boundsOf, landCount } from './select.js';
import { PAGE } from './page.js';
import { farFeatures, farPlan, loadFar } from './far.js';
import Admin from './Admin.jsx';


const TILES_URL = import.meta.env.VITE_TILES_URL
  || new URL(`${import.meta.env.BASE_URL}data/sectors.pmtiles`, window.location.href).href;
const tileLoader = createTileLoader(TILES_URL); // keeps and prefetches tiles, see tiles.js
maplibregl.addProtocol('pmtiles', tileLoader.protocol);
// railways (Natural Earth, see tools/build_rails.sh): a small separate file, loaded only when switched on
const RAILS_URL = new URL(`${import.meta.env.BASE_URL}data/rails.pmtiles`, window.location.href).href;
const railsLoader = createTileLoader(RAILS_URL, { cacheName: 'politds-rails' });
maplibregl.addProtocol('rails', railsLoader.protocol);

// The admin panel opens at <site>/admin (or <site>/#admin).
const ADMIN = PAGE === 'admin';

function loadMapType() {
  try { return localStorage.getItem('mapType') || 'political'; } catch { return 'political'; }
}

/**
 * The outline of a country's hand-drawn regions is drawn as a border, but where such a region touches the
 * same country's ordinary districts it is not a border at all (it would cut the country in two). For the part
 * on screen, look a few pixels to each side of the outline and leave out the pieces with the same owner on
 * both sides. Runs after the map has drawn (it reads what is on screen).
 */
let trimTimer = null;
function trimBorders(map, outlines, overrideBySid, farMain) {
  clearTimeout(trimTimer);
  if (!outlines?.features.length) return;
  trimTimer = setTimeout(() => {
    if (!map.areTilesLoaded()) { map.once('idle', () => trimBorders(map, outlines, overrideBySid, farMain)); return; }
    const layers = ['custom-fill', 'shapes-fill', 'sectors-fill', 'far-fill', 'countries-fill'].filter((id) => map.getLayer(id));
    const canvas = map.getCanvas();
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const ownerAt = (x, y) => {
      if (x < 0 || y < 0 || x > W || y > H) return undefined;
      const f = map.queryRenderedFeatures([x, y], { layers })[0];
      if (!f) return null; // sea
      const p = f.properties;
      if (f.layer.id === 'sectors-fill') return overrideBySid[p.sid]?.owner ?? p.iso;
      if (f.layer.id === 'countries-fill') return farMain[p.iso] ?? p.iso;
      return p.owner;
    };
    const STEP = 6, SIDE = 3; // pixels
    const features = outlines.features.map((feat) => {
      const keep = [];
      for (const ring of feat.geometry.coordinates) {
        let run = [];
        let left = 0; // pixels until the next look to the sides
        let border = true;
        for (let i = 0; i < ring.length; i++) {
          const pt = map.project(ring[i]);
          if (i > 0) {
            const prev = map.project(ring[i - 1]);
            const dx = pt.x - prev.x, dy = pt.y - prev.y;
            const len = Math.hypot(dx, dy);
            left -= len;
            const onScreen = (pt.x >= 0 && pt.x <= W && pt.y >= 0 && pt.y <= H) || (prev.x >= 0 && prev.x <= W && prev.y >= 0 && prev.y <= H);
            if (!onScreen) border = true; // off screen: keep, it is trimmed when it comes into view
            else if (left <= 0 && len > 0) {
              left = STEP;
              const mx = (pt.x + prev.x) / 2, my = (pt.y + prev.y) / 2;
              const nx = (-dy / len) * SIDE, ny = (dx / len) * SIDE;
              const a = ownerAt(mx + nx, my + ny), b = ownerAt(mx - nx, my - ny);
              border = !(a && a === b);
            }
            if (border) {
              if (!run.length) run.push(ring[i - 1]);
              run.push(ring[i]);
            } else if (run.length) {
              if (run.length > 1) keep.push(run);
              run = [];
            }
          }
        }
        if (run.length > 1) keep.push(run);
      }
      return { ...feat, geometry: { type: 'MultiLineString', coordinates: keep } };
    });
    map.getSource('custom-borders')?.setData({ type: 'FeatureCollection', features });
  }, 250);
}

/** Padding for fitBounds, so the shape lands beside the admin panel (above it on a phone), not under it. */
function freeArea(map) {
  const { clientWidth: w, clientHeight: h } = map.getContainer();
  if (w <= 640) return { top: 110, bottom: Math.round(h * 0.5) + 10, left: 30, right: 30 };
  return { top: 80, bottom: 50, right: 50, left: ADMIN ? 400 : 50 };
}

export default function App() {
  const container = useRef(null);
  const mapRef = useRef(null);
  const selectedRef = useRef(null);
  const pickedRef = useRef(new Map()); // sid -> {sid, name, rid, iso}
  const [lang, setLang] = useState(loadLang);
  const [mapType, setMapType] = useState(loadMapType);
  const [roads, setRoads] = useState(() => { try { return localStorage.getItem('roads') !== 'off'; } catch { return true; } });
  const [rails, setRails] = useState(() => { try { return localStorage.getItem('rails') === 'on'; } catch { return false; } });
  const [state, setState] = useState(null);
  const [mapReady, setMapReady] = useState(false);
  const [alliance, setAlliance] = useState('');
  const [selection, setSelection] = useState(null);
  const [pickedVersion, setPickedVersion] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [drawCoords, setDrawCoords] = useState([]);
  const [drawActive, setDrawActive] = useState(false);
  // 'polygon' (points) or 'brush' for borders, 'line' (points) or 'freeline' (drawn by hand) for front lines
  const [drawMode, setDrawMode] = useState('polygon');
  const drawActiveRef = useRef(false);
  const drawModeRef = useRef('polygon');
  // brush: painted square cells (4 px at the zoom where painting starts, split in four after zooming in);
  // px is the width of the brush on the screen
  const brushRef = useRef({ cells: new Set(), size: null, down: false, last: null, px: 12, erase: false, history: [] });
  const [brushTick, setBrushTick] = useState(0); // grows with every change of the painted cells
  const [brushCount, setBrushCount] = useState(0);
  const [brushOpts, setBrushOpts] = useState({ px: 12, erase: false });
  const [fillNote, setFillNote] = useState(''); // why the fill did nothing
  const [menu, setMenu] = useState(''); // open toolbar menu: '', 'shot' or 'find'
  const [shotBusy, setShotBusy] = useState(false);
  const [shotError, setShotError] = useState('');
  const saveImage = async (kind) => {
    setMenu(''); setShotError(''); setShotBusy(true);
    try { await exportMapImage(mapRef.current, kind, { lang }); }
    catch (e) { setShotError(e.message ?? String(e)); setTimeout(() => setShotError(''), 8000); }
    finally { setShotBusy(false); }
  };
  const indexRef = useRef(null);        // admin panel: every district, see select.js
  const pickHistoryRef = useRef([]);    // earlier selections, for «back»
  const adminClickRef = useRef(null);   // when set, a click on the map goes to the admin panel instead of selecting
  const [pickMode, setPickMode] = useState('one'); // what a click selects: 'one' district, 'region', 'country', or 'box'
  const pickModeRef = useRef('one');
  const frontsKeyRef = useRef('');
  const bordersKeyRef = useRef('');
  const outlinesRef = useRef(null); // full outlines of hand-drawn regions, before trimming
  const trimRef = useRef(null);     // re-trims them for the part of the world on screen
  const t = STRINGS[lang];

  const reload = useCallback(
    () => loadState().then((next) => { setState(next); setLoadError(''); }).catch((e) => { console.error(e); setLoadError(e.message ?? String(e)); }),
    [],
  );

  useEffect(() => {
    reload();
    return subscribe(reload);
  }, [reload]);

  // In the admin panel: the list of all districts, for selecting many at once
  useEffect(() => {
    if (!ADMIN) return;
    fetch(`${import.meta.env.BASE_URL}data/districts.json`)
      .then((r) => r.json()).then((d) => { indexRef.current = indexDistricts(d); }).catch(console.error);
  }, []);

  // Map
  useEffect(() => {
    let map;
    loadBaseStyle(lang).then((style) => {
      map = new maplibregl.Map({
        container: container.current,
        style,
        center: [25, 45],
        zoom: 2.3,
        minZoom: 1,
        maxZoom: 12,
        maxTileCacheZoomLevels: 12, // keep drawn tiles of many zooms, so zooming back does not redraw them
        attributionControl: { compact: true, customAttribution: 'PolitDS Map by nazyxxs' },
        dragRotate: false,
        pitchWithRotate: false,
        boxZoom: !ADMIN, // there Shift + click selects a region and Shift + drag a box
      });
      map.touchZoomRotate.disableRotation();
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
      mapRef.current = map;
      window.__politdsMap = map; // handy for debugging in the browser console
      // soon after the start: fetch the far zooms of the whole world; after every move: the next zoom on screen
      map.once('load', () => setTimeout(() => tileLoader.prefetchWorld(), 1500));
      map.on('moveend', () => tileLoader.prefetchNextZoom(map));
      map.on('moveend', () => trimRef.current?.());
      // MapLibre opens the list of sources by itself at the start, and on a phone it covers the map. There it
      // starts folded into the «i» button; the short credit next to the button (.credit) is always visible.
      if (container.current.clientWidth <= 640) {
        const fold = () => {
          const a = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
          a?.classList.remove('maplibregl-compact-show');
          a?.removeAttribute('open');
        };
        fold();
        map.on('styledata', fold);
        map.on('sourcedata', fold);
        const stop = () => { map.off('styledata', fold); map.off('sourcedata', fold); };
        map.getContainer().querySelector('.maplibregl-ctrl-attrib-button')?.addEventListener('click', stop, { capture: true, once: true });
      }
      map.on('load', () => {
        const layers = map.getStyle().layers;
        // Our colours cover the base map's land, parks and towns (no white spots), but stay under
        // rivers, roads and labels. Water is drawn again on top so lakes and coasts stay crisp.
        const firstSymbol = layers.find((l) => l.type === 'symbol')?.id;
        const ABOVE = ['waterway', 'transportation', 'building', 'aeroway'];
        const beforeId = layers.find((l) => ABOVE.includes(l['source-layer']) || l.type === 'symbol')?.id;
        const water = layers.find((l) => l['source-layer'] === 'water' && l.type === 'fill');
        if (water) map.setPaintProperty(water.id, 'fill-color', WATER);
        if (layers.find((l) => l.id === 'background')) map.setPaintProperty('background', 'background-color', navigator.onLine === false ? WATER : LAND);

        map.addSource('satellite', {
          type: 'raster', tiles: [SATELLITE_TILES], tileSize: 256, maxzoom: 14, attribution: SATELLITE_ATTRIBUTION,
        });
        map.addSource('dem', {
          type: 'raster-dem', tiles: [DEM_TILES], encoding: 'terrarium', tileSize: 256, maxzoom: 12,
          attribution: 'Terrain: Mapzen, AWS',
        });
        map.addLayer({
          id: 'relief', type: 'hillshade', source: 'dem',
          paint: { 'hillshade-exaggeration': 0.25, 'hillshade-shadow-color': '#3d3d3d', 'hillshade-highlight-color': '#ffffff' },
        }, beforeId);
        map.addSource('politds', {
          type: 'vector',
          url: `pmtiles://${TILES_URL}`,
          promoteId: { sectors: 'sid', regions: 'rid' },
          attribution: 'Boundaries: geoBoundaries (CC BY 4.0), Natural Earth',
        });
        const [under, fill, occupied, ...lines] = sectorLayers(['get', 'iso'], ['get', 'iso'], {});
        map.addLayer(under, 'relief');
        // small districts that the tiles leave out from far away and that are not like the rest of their country, see far.js
        map.addSource('far', { type: 'geojson', tolerance: 0.1, data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: 'far-fill', type: 'fill', source: 'far', maxzoom: under.maxzoom,
          paint: { 'fill-color': '#999', 'fill-antialias': false } }, 'relief');
        map.addLayer({ id: 'far-occupied', type: 'fill', source: 'far', maxzoom: under.maxzoom,
          filter: ['!=', ['get', 'owner'], ['get', 'controller']],
          paint: { 'fill-pattern': ['concat', 'hatch-', ['get', 'controller']] } }, 'relief');
        map.addLayer(fill, 'relief');
        map.addLayer(occupied, 'relief');
        // Districts reshaped by a drawing (kind 'sector') sit with the other districts, under the borders;
        // hand-drawn regions (kind 'custom') go over the old region and country borders, which they replace.
        map.addSource('custom', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'sid' });
        const isCustom = ['==', ['get', 'kind'], 'custom'];
        map.addLayer({ id: 'shapes-fill', type: 'fill', source: 'custom', filter: ['!', isCustom],
          paint: { 'fill-color': '#999', 'fill-opacity': 1 } }, 'relief');
        // a thin line in the fill colour hides hairline gaps between these shapes and the simplified tiles
        map.addLayer({ id: 'shapes-edge', type: 'line', source: 'custom', filter: ['!', isCustom],
          paint: { 'line-color': '#999', 'line-width': 1.2 } }, 'relief');
        map.addLayer({ id: 'shapes-occupied', type: 'fill', source: 'custom',
          filter: ['all', ['!', isCustom], ['!=', ['get', 'owner'], ['get', 'controller']]],
          paint: { 'fill-pattern': ['concat', 'hatch-', ['get', 'controller']] } }, 'relief');
        // over the colours, under the borders (see MAP_TYPES)
        map.addLayer({ id: 'satellite', type: 'raster', source: 'satellite', layout: { visibility: 'none' },
          paint: { 'raster-opacity': OVER_OPACITY.satellite } }, 'relief');
        map.addLayer({ id: 'veil', type: 'fill', source: 'politds', 'source-layer': 'countries', layout: { visibility: 'none' },
          paint: { 'fill-color': '#f2efe9', 'fill-opacity': OVER_OPACITY.veil } }, 'relief');
        for (const layer of lines.filter((l) => l.id === 'regions-line' || l.id === 'countries-line')) map.addLayer(layer, 'relief');
        map.addLayer({ id: 'custom-fill', type: 'fill', source: 'custom', filter: isCustom,
          paint: { 'fill-color': '#999', 'fill-opacity': 1 } }, 'relief');
        // wider: it also hides the half of an old border line that would stick out past a drawn region
        map.addLayer({ id: 'custom-edge', type: 'line', source: 'custom', filter: isCustom,
          paint: { 'line-color': '#999', 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.2, 6, 2.6] } }, 'relief');
        map.addLayer({ id: 'custom-occupied', type: 'fill', source: 'custom',
          filter: ['all', isCustom, ['!=', ['get', 'owner'], ['get', 'controller']]],
          paint: { 'fill-pattern': ['concat', 'hatch-', ['get', 'controller']] } }, 'relief');
        // country borders around hand-drawn regions: the outline of all such regions of one owner together
        map.addSource('custom-borders', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: 'custom-borders', type: 'line', source: 'custom-borders', layout: { 'line-join': 'round' },
          paint: { 'line-color': '#111111', 'line-opacity': 0.85, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.5, 6, 1.8] } },
        'relief');
        if (water) {
          map.addLayer({
            id: 'water-over', type: 'fill', source: water.source, 'source-layer': 'water',
            // lakes and rivers only: the sea along the coast would cut the coast line into dashes
            filter: ['all', water.filter ?? true, ['!=', ['get', 'class'], 'ocean']], paint: { 'fill-color': WATER },
          }, beforeId);
        }
        for (const layer of lines.filter((l) => l.id !== 'regions-line' && l.id !== 'countries-line')) map.addLayer(layer, firstSymbol);
        map.addLayer({
          id: 'custom-line', type: 'line', source: 'custom',
          paint: {
            'line-color': ['case', ['boolean', ['feature-state', 'picked'], false], '#ffd400', '#111'],
            'line-opacity': ['case', ['boolean', ['feature-state', 'picked'], false], 1, 0.25],
            // zoom must be the outermost expression
            'line-width': ['interpolate', ['linear'], ['zoom'],
              3, ['case', ['boolean', ['feature-state', 'picked'], false], 2.2, 0.3],
              8, ['case', ['boolean', ['feature-state', 'picked'], false], 2.2, 0.5]],
          },
        }, firstSymbol);
        // Outline of picked hand-drawn / reshaped regions
        map.addSource('picked', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: 'picked-line', type: 'line', source: 'picked', paint: {
          // yellow for regions picked in the admin, dark like a selected district on the public map
          'line-color': ['case', ['==', ['get', 'sel'], 1], '#111111', '#ffd400'],
          'line-width': ['case', ['==', ['get', 'sel'], 1], 2.5, 2.4] } });
        // Front lines: drawn by curators, labelled with the war's name
        map.addSource('fronts', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: 'fronts-casing', type: 'line', source: 'fronts', layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#ffffff', 'line-opacity': 0.85,
            'line-width': ['interpolate', ['linear'], ['zoom'], 3, 3.5, 8, 7] } });
        map.addLayer({ id: 'fronts-line', type: 'line', source: 'fronts', layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': ['coalesce', ['get', 'color'], '#d7191c'],
            'line-width': ['interpolate', ['linear'], ['zoom'], 3, 2, 8, 4] } });
        // labels get their own source: while fonts load, a symbol layer holds back the tiles of its whole source
        map.addSource('front-labels', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: 'fronts-label', type: 'symbol', source: 'front-labels', minzoom: 4,
          layout: { 'symbol-placement': 'line', 'text-field': ['get', 'war_name'], 'text-font': ['Noto Sans Bold'],
            'text-size': 12, 'text-offset': [0, -1.1], 'symbol-spacing': 400 },
          paint: { 'text-color': ['coalesce', ['get', 'color'], '#d7191c'], 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 } });
        // Polygon being drawn
        map.addSource('draw', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer({ id: 'draw-fill', type: 'fill', source: 'draw', filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { 'fill-antialias': false, 'fill-color': '#ffd400', 'fill-opacity': ['case', ['==', ['get', 'brush'], true], 0.5, 0.25] } });
        map.addLayer({ id: 'draw-line', type: 'line', source: 'draw', filter: ['!=', ['get', 'brush'], true],
          paint: { 'line-color': '#ffd400', 'line-width': 2.5, 'line-dasharray': [2, 1] } });
        map.addLayer({ id: 'draw-points', type: 'circle', source: 'draw', filter: ['==', ['geometry-type'], 'Point'],
          paint: { 'circle-radius': 5, 'circle-color': '#ffd400', 'circle-stroke-color': '#111', 'circle-stroke-width': 1.5 } });
        map.addSource('country-labels', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        map.addLayer(labelLayer);
        setMapReady(true);
      });
      map.on('styleimagemissing', (e) => {
        if (e.id.startsWith('hatch-') && !map.hasImage(e.id)) map.addImage(e.id, hatchImage('#444444'));
      });
    });
    return () => map?.remove();
    // The map is created once; language and type changes are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allianceMembers = useMemo(() => {
    const a = state?.alliances.find((x) => x.id === alliance);
    return a ? new Set(a.members) : null;
  }, [state, alliance]);

  const overrideBySid = useMemo(
    () => Object.fromEntries((state?.overrides ?? []).map((o) => [o.sid, o])),
    [state],
  );

  const far = useMemo(() => farPlan(state ?? {}), [state]);

  // Apply state to the map
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !state) return;
    const owner = ownerExpr(state.overrides);
    const controller = controllerExpr(state.overrides);
    const colors = countryColors(state.countries, allianceMembers);
    const custom = state.custom ?? [];
    for (const code of new Set([...state.overrides.map((o) => o.controller), ...custom.map((c) => c.controller)])) {
      const id = `hatch-${code}`;
      const img = hatchImage(colors[code] ?? '#444444');
      if (map.hasImage(id)) map.updateImage(id, img); else map.addImage(id, img);
    }
    map.setPaintProperty('sectors-fill', 'fill-color', colorExpr(owner, colors));
    // the whole country, seen where its districts are too small to be drawn: in the colour of who owns most of it now
    map.setPaintProperty('countries-fill', 'fill-color', colorExpr(['get', 'iso'],
      { ...colors, ...Object.fromEntries(Object.entries(far.main).map(([iso, owner]) => [iso, colors[owner] ?? colors[iso]])) }));
    map.setPaintProperty('far-fill', 'fill-color', colorExpr(['get', 'owner'], colors));
    map.setFilter('sectors-occupied', ['!=', owner, controller]);
    map.setPaintProperty('sectors-occupied', 'fill-pattern', ['concat', 'hatch-', controller]);
    // Districts reshaped by a drawing are hidden in the tiles and drawn from their new shape instead
    const shapes = state.shapes ?? {};
    const hidden = Object.keys(shapes);
    const notHidden = hidden.length ? ['!', ['in', ['get', 'sid'], ['literal', hidden]]] : true;
    // In sectors-fill the old tile stays under its new shape: that fills the hairline seams between the shape
    // and the (simplified) neighbouring tiles.
    for (const id of ['sectors-line', 'sectors-selected']) map.setFilter(id, notHidden);
    map.setFilter('countries-line', borderFilter(state.overrides, hidden));
    map.setFilter('sectors-occupied', ['all', ['!=', owner, controller], notHidden]);
    const feats = [];
    for (const [sid, sh] of Object.entries(shapes)) {
      if (!sh.geometry) continue;
      const o = overrideBySid[sid];
      feats.push({ type: 'Feature', geometry: sh.geometry, properties: {
        sid, kind: 'sector', name: sh.name, rid: sh.rid, iso: sh.iso,
        owner: o?.owner ?? sh.iso, controller: o?.controller ?? o?.owner ?? sh.iso } });
    }
    for (const c of custom) {
      feats.push({ type: 'Feature', geometry: c.geometry, properties: {
        sid: String(c.id), kind: 'custom', name: c.name ?? 'Нова територія', iso: c.owner, owner: c.owner, controller: c.controller } });
    }
    map.getSource('custom').setData({ type: 'FeatureCollection', features: feats });
    map.setPaintProperty('custom-fill', 'fill-color', colorExpr(['get', 'owner'], colors));
    map.setPaintProperty('shapes-fill', 'fill-color', colorExpr(['get', 'owner'], colors));
    map.setPaintProperty('custom-edge', 'line-color', colorExpr(['get', 'owner'], colors));
    map.setPaintProperty('shapes-edge', 'line-color', colorExpr(['get', 'owner'], colors));
    const bordersKey = JSON.stringify(custom.map((c) => [c.id, c.owner, JSON.stringify(c.geometry).length]));
    if (bordersKey !== bordersKeyRef.current) {
      bordersKeyRef.current = bordersKey;
      outlinesRef.current = ownerOutlines(custom);
      map.getSource('custom-borders').setData(outlinesRef.current);
    }
    trimRef.current = () => trimBorders(map, outlinesRef.current, overrideBySid, far.main);
    trimRef.current();
    // a country keeps its label only while it still holds territory
    const count = landCount(state);
    const active = Object.fromEntries(Object.entries(state.countries)
      .filter(([code, c]) => c.is_active !== false && (state.counts ? (count[code] ?? 0) > 0 : true)));
    map.getSource('country-labels').setData(labelsGeoJSON(active, lang));
    const frontsData = { type: 'FeatureCollection', features: (state.fronts ?? []).map((f) => ({
      type: 'Feature', geometry: f.geometry, properties: { id: String(f.id), war_name: f.war_name ?? '', color: f.color || '#d7191c' } })) };
    const frontsKey = JSON.stringify(frontsData);
    if (frontsKey !== frontsKeyRef.current) {
      frontsKeyRef.current = frontsKey;
      map.getSource('fronts').setData(frontsData);
      map.getSource('front-labels').setData(frontsData);
    }
  }, [state, mapReady, allianceMembers, lang, overrideBySid, far]);

  // ... and its districts that belong to somebody else: their rough shapes come from a small file per country
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return undefined;
    let gone = false;
    Promise.all(far.mixed.map(async (iso) => [iso, await loadFar(iso)])).then((list) => {
      if (gone || !map.getSource('far')) return;
      map.getSource('far').setData({ type: 'FeatureCollection', features: farFeatures(Object.fromEntries(list), far.main, overrideBySid) });
    });
    return () => { gone = true; };
  }, [far, overrideBySid, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && mapReady) applyMapType(map, mapType);
    try { localStorage.setItem('mapType', mapType); } catch {}
  }, [mapType, mapReady]);

  // Without a connection there are no sea tiles from the base map: the empty background has to be the sea then
  const offline = !!state?.offlineSince;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !map.getLayer('background')) return;
    map.setPaintProperty('background', 'background-color', offline || navigator.onLine === false ? WATER : LAND);
  }, [offline, mapReady]);

  // roads, railways and their labels from the base map
  useEffect(() => {
    try { localStorage.setItem('roads', roads ? 'on' : 'off'); } catch {}
    const map = mapRef.current;
    if (!map || !mapReady) return;
    for (const l of map.getStyle().layers) {
      if (['transportation', 'transportation_name'].includes(l['source-layer'])) {
        map.setLayoutProperty(l.id, 'visibility', roads ? 'visible' : 'none');
      }
    }
  }, [roads, mapReady]);

  // railways: our own layer (the base map has them only from zoom 8)
  useEffect(() => {
    try { localStorage.setItem('rails', rails ? 'on' : 'off'); } catch {}
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (rails && !map.getSource('rails')) {
      map.addSource('rails', { type: 'vector', url: `rails://${RAILS_URL}`, attribution: 'Railways: Natural Earth' });
      const before = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
      // t: 1 main lines, 2 regional, 3 local (tools/build_rails.sh). Zoomed out only the main ones are drawn,
      // so the map does not turn into a mesh.
      const main = ['==', ['get', 't'], 1];
      const width = (kMain, kOther) => ['interpolate', ['linear'], ['zoom'],
        ...[[3, 0.6], [6, 1.4], [9, 2.6], [12, 4]].flatMap(([z, w]) => [z, ['case', main, w * kMain, w * kOther]])];
      const tiers = [[1, 2], [2, 5], [3, 6]]; // [t, first zoom]
      for (const [tier, minzoom] of tiers) {
        map.addLayer({
          id: `rails-casing-${tier}`, type: 'line', source: 'rails', 'source-layer': 'rails',
          filter: ['==', ['get', 't'], tier], minzoom,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': '#2b2b2b', 'line-width': width(1.6, 1.1),
            'line-opacity': ['interpolate', ['linear'], ['zoom'], 3, 0.65, 6, 0.9],
          },
        }, before);
      }
      for (const [tier, minzoom] of tiers) {
        map.addLayer({
          id: `rails-dash-${tier}`, type: 'line', source: 'rails', 'source-layer': 'rails',
          filter: ['==', ['get', 't'], tier], minzoom: Math.max(6, minzoom),
          paint: { 'line-color': '#f4f4f4', 'line-width': width(0.8, 0.5), 'line-dasharray': [3, 3] },
        }, before);
      }
    }
    for (const id of [1, 2, 3].flatMap((t) => [`rails-casing-${t}`, `rails-dash-${t}`])) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', rails ? 'visible' : 'none');
    }
  }, [rails, mapReady]);

  // Language of base map labels
  useEffect(() => {
    const map = mapRef.current;
    if (map && mapReady) setLabelLanguage(map.getStyle().layers, lang, map);
    saveLang(lang);
    document.documentElement.lang = lang;
  }, [lang, mapReady]);

  const select = useCallback((sid) => {
    const map = mapRef.current;
    if (selectedRef.current) map.setFeatureState({ source: 'politds', sourceLayer: 'sectors', id: selectedRef.current }, { selected: false });
    selectedRef.current = sid;
    if (sid) map.setFeatureState({ source: 'politds', sourceLayer: 'sectors', id: sid }, { selected: true });
  }, []);

  const setPicked = useCallback((sid, info, on) => {
    const map = mapRef.current;
    const prev = pickedRef.current.get(sid);
    const overlay = (info ?? prev)?.overlay;
    if (on) pickedRef.current.set(sid, info); else pickedRef.current.delete(sid);
    if (overlay) map.setFeatureState({ source: 'custom', id: sid }, { picked: on });
    else map.setFeatureState({ source: 'politds', sourceLayer: 'sectors', id: sid }, { picked: on });
  }, []);

  /** Before every change of the selection: «back» (or Ctrl+Z) returns to it. */
  const rememberPicked = useCallback(() => {
    pickHistoryRef.current.push(new Map(pickedRef.current));
    if (pickHistoryRef.current.length > 30) pickHistoryRef.current.shift();
  }, []);

  /** Makes the selection exactly this: sid -> info. */
  const replacePicked = useCallback((next) => {
    for (const sid of [...pickedRef.current.keys()]) if (!next.has(sid)) setPicked(sid, null, false);
    for (const [sid, d] of next) if (!pickedRef.current.has(sid)) setPicked(sid, d, true);
    setPickedVersion((v) => v + 1);
  }, [setPicked]);

  const clearPicked = useCallback((keep = true) => {
    if (keep) rememberPicked(); else pickHistoryRef.current = []; // after a change of the map there is nothing to go back to
    replacePicked(new Map());
  }, [rememberPicked, replacePicked]);

  const undoPicked = useCallback(() => {
    const prev = pickHistoryRef.current.pop();
    if (prev) replacePicked(prev);
  }, [replacePicked]);

  /** Adds many districts at once; if all of them are selected already, takes them out. */
  const pickMany = useCallback((list) => {
    if (!list.length) return;
    rememberPicked();
    const next = new Map(pickedRef.current);
    const out = allPicked(list, next);
    for (const d of list) if (out) next.delete(d.sid); else if (!next.has(d.sid)) next.set(d.sid, d);
    replacePicked(next);
  }, [rememberPicked, replacePicked]);

  const latest = useRef({ state: null, overrides: {} }); // for the map's event handlers
  latest.current = { state, overrides: overrideBySid, far };
  const pickRegion = useCallback((rid) => pickMany(indexRef.current ? ofRegion(indexRef.current, rid, latest.current.state) : []), [pickMany]);
  const pickCountry = useCallback((code) => pickMany(indexRef.current
    ? ofCountry(indexRef.current, code, latest.current.state, latest.current.overrides) : []), [pickMany]);
  /** From the change log: selects these districts and moves the map to them. false: none is left. */
  const showDistricts = useCallback((sids) => {
    const list = indexRef.current ? bySids(indexRef.current, sids, latest.current.state) : [];
    const bounds = boundsOf(list.map((d) => d.at).filter(Boolean));
    if (!bounds) return false;
    rememberPicked();
    replacePicked(new Map(list.map((d) => [d.sid, d])));
    mapRef.current.fitBounds(bounds, { padding: freeArea(mapRef.current), maxZoom: 7 });
    return true;
  }, [rememberPicked, replacePicked]);

  // ---- Selecting by a box: the «Рамка» mode, or Shift + drag in any mode
  useEffect(() => {
    const map = mapRef.current;
    if (!ADMIN || !map || !mapReady) return undefined;
    const el = map.getCanvasContainer();
    const frame = document.createElement('div');
    frame.className = 'pick-box';
    let from = null, pointer = null;
    const stop = () => {
      from = null; pointer = null; frame.remove();
      if (pickModeRef.current !== 'box' && !drawActiveRef.current) map.dragPan.enable();
    };
    const down = (e) => {
      if (from) { if (e.pointerId !== pointer) stop(); return; } // a second finger: zooming, not a box
      const shift = e.pointerType === 'mouse' && e.shiftKey;
      if (e.button !== 0 || drawActiveRef.current || adminClickRef.current || !(shift || pickModeRef.current === 'box')) return;
      if (!e.isPrimary) return;
      const r = map.getCanvas().getBoundingClientRect(); // the container itself has no height
      from = [e.clientX - r.left, e.clientY - r.top]; pointer = e.pointerId;
      map.dragPan.disable();
    };
    const corners = (e) => {
      const r = map.getCanvas().getBoundingClientRect(); // the container itself has no height
      const x = Math.min(Math.max(e.clientX - r.left, 0), r.width), y = Math.min(Math.max(e.clientY - r.top, 0), r.height);
      return [Math.min(from[0], x), Math.min(from[1], y), Math.max(from[0], x), Math.max(from[1], y)];
    };
    const small = ([x0, y0, x1, y1]) => Math.hypot(x1 - x0, y1 - y0) < 6; // that was a click
    const move = (e) => {
      if (!from || e.pointerId !== pointer) return;
      const [x0, y0, x1, y1] = corners(e);
      if (small([x0, y0, x1, y1])) return;
      if (!frame.isConnected) el.appendChild(frame);
      Object.assign(frame.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    };
    const up = (e) => {
      if (!from || e.pointerId !== pointer) return;
      const box = corners(e);
      stop();
      if (small(box) || !indexRef.current) return;
      const a = map.unproject([box[0], box[3]]), b = map.unproject([box[2], box[1]]);
      pickMany(inBox(indexRef.current, [a.lng, a.lat, b.lng, b.lat], latest.current.state));
    };
    el.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', stop);
    return () => {
      stop();
      el.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', stop);
    };
  }, [mapReady, pickMany]);

  // ---- Drawing a polygon
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (drawMode === 'brush') {
      const b = brushRef.current;
      const feats = b.size ? cellRects(b.cells, b.size).map((coordinates) => ({ type: 'Feature', properties: { brush: true }, geometry: { type: 'Polygon', coordinates } })) : [];
      map.getSource('draw').setData({ type: 'FeatureCollection', features: feats });
      return;
    }
    const line = drawMode === 'line' || drawMode === 'freeline';
    const feats = (drawMode === 'freeline' ? [] : drawCoords)
      .map((c) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: {} }));
    if (drawCoords.length >= 2) {
      feats.push({ type: 'Feature', properties: {},
        geometry: { type: 'LineString', coordinates: drawActive || line ? drawCoords : [...drawCoords, drawCoords[0]] } });
    }
    if (!line && drawCoords.length >= 3) {
      feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...drawCoords, drawCoords[0]]] } });
    }
    map.getSource('draw').setData({ type: 'FeatureCollection', features: feats });
  }, [drawCoords, drawActive, drawMode, mapReady, brushTick]);

  useEffect(() => {
    drawActiveRef.current = drawActive;
    drawModeRef.current = drawMode;
    const map = mapRef.current;
    if (!map) return;
    if (drawActive) map.doubleClickZoom.disable(); else map.doubleClickZoom.enable();
    // the brush and the hand-drawn line use the drag, so the map does not move with one finger / the mouse
    const dragDraw = drawActive && (drawMode === 'freeline' || (drawMode === 'brush' && !brushOpts.pan && !brushOpts.fill));
    if (dragDraw || (!drawActive && pickMode === 'box')) map.dragPan.disable(); else map.dragPan.enable();
    map.getCanvas().style.cursor = drawActive || pickMode === 'box' ? 'crosshair' : '';
  }, [drawActive, drawMode, brushOpts.pan, brushOpts.fill, pickMode]);

  useEffect(() => {
    brushRef.current.px = brushOpts.px; brushRef.current.erase = brushOpts.erase; brushRef.current.pan = !!brushOpts.pan; brushRef.current.fill = !!brushOpts.fill;
  }, [brushOpts]);

  const showBrush = useCallback(() => {
    setBrushCount(brushRef.current.cells.size);
    setBrushTick((n) => n + 1);
    setFillNote('');
  }, []);
  const emptyBrush = () => {
    Object.assign(brushRef.current, { cells: new Set(), size: null, last: null, down: false, history: [] });
    showBrush();
  };
  /** Takes back the last brush stroke (also Ctrl+Z). */
  const undoStroke = useCallback(() => {
    const b = brushRef.current;
    if (!b.history.length) return;
    Object.assign(b, b.history.pop());
    if (!b.cells.size && !b.history.length) b.size = null; // nothing painted: the next stroke picks a new grid
    showBrush();
  }, [showBrush]);

  const isBrush = drawMode === 'brush';
  const draw = {
    active: drawActive,
    mode: drawMode,
    finished: !drawActive && (isBrush ? brushCount > 0 : drawCoords.length >= (drawMode === 'line' || drawMode === 'freeline' ? 2 : 3)),
    points: isBrush ? brushCount : drawCoords.length,
    coords: drawCoords,
    brush: brushOpts,
    setBrush: (patch) => { setFillNote(''); setBrushOpts((o) => ({ ...o, ...patch })); },
    note: fillNote,
    start: (mode = 'polygon') => {
      emptyBrush();
      setBrushOpts((o) => ({ ...o, erase: false, pan: false, fill: false }));
      setDrawMode(mode); setDrawCoords([]); setDrawActive(true);
    },
    finish: () => setDrawActive(false),
    undoPoint: () => setDrawCoords((c) => c.slice(0, -1)),
    resume: () => setDrawActive(true), // back to painting after «Готово»
    strokes: brushRef.current.history.length,
    undoStroke,
    clearBrush: () => {
      if (!brushRef.current.cells.size) return;
      brushRef.current.history.push({ cells: brushRef.current.cells, size: brushRef.current.size });
      brushRef.current.cells = new Set(); showBrush();
    },
    reset: () => {
      emptyBrush();
      setDrawCoords([]); setDrawActive(false);
    },
    /** Cut the districts under the drawing; returns the edit to save, or throws with a message. */
    compute: async ({ owner, controller, name }) => {
      const map = mapRef.current;
      const drawn = isBrush
        ? { type: 'MultiPolygon', coordinates: cellsToMP(brushRef.current.cells, brushRef.current.size) }
        : { type: 'Polygon', coordinates: [[...drawCoords, drawCoords[0]]] };
      if (isBrush && !drawn.coordinates.length) throw new Error('Нічого не намальовано.');
      const db = bbox(drawn.type === 'MultiPolygon' ? drawn.coordinates : [drawn.coordinates]);
      // which countries' district files we need: whatever is under the drawing on screen
      const a = map.project([db[0], db[1]]), b = map.project([db[2], db[3]]);
      const box = [[Math.min(a.x, b.x) - 30, Math.min(a.y, b.y) - 30], [Math.max(a.x, b.x) + 30, Math.max(a.y, b.y) + 30]];
      const under = map.queryRenderedFeatures(box, { layers: ['sectors-fill', 'shapes-fill', 'custom-fill'] });
      // regions under the drawing, plus their neighbours' regions are not needed: scraps only join districts
      // that touch them, and those are under the drawing's bounding box too
      const keys = new Set();
      for (const f of under) {
        const p = f.properties;
        if (p.kind === 'custom') continue;
        keys.add(p.rid || `_${p.iso}`);
      }
      const items = [];
      const near = [db[0] - 0.5, db[1] - 0.5, db[2] + 0.5, db[3] + 0.5];
      for (const key of keys) {
        const geo = await loadRegionGeo(key);
        for (const f of geo.features) {
          const sid = f.properties.sid;
          const sh = state.shapes?.[sid];
          const g = sh ? sh.geometry : f.geometry;
          if (!g) continue;
          const mp = toMP(g);
          if (!hit(bbox(mp), near)) continue;
          const o = overrideBySid[sid];
          items.push({
            key: sid, kind: 'sector', mp,
            owner: o?.owner ?? f.properties.iso, controller: o?.controller ?? o?.owner ?? f.properties.iso,
            meta: { iso: f.properties.iso, name: f.properties.name, rid: f.properties.rid },
          });
        }
      }
      for (const c of state.custom ?? []) {
        items.push({ key: c.id, kind: 'custom', mp: toMP(c.geometry), owner: c.owner, controller: c.controller });
      }
      // the country that takes the land keeps its own territory: the drawing is cut along its border
      const taker = controller;
      const own = (it) => it.owner === taker && it.controller === taker;
      // land that is already like this (occupied earlier by the same country) stays in its old region:
      // the drawing is cut along the old line and only the new land is added
      const done = (it) => it.owner === owner && it.controller === controller;
      const res = cutWithPolygon(drawn, items, { protect: (it) => own(it) || done(it), keepShape: (it) => !own(it) });
      if (!res.piece) {
        throw new Error(items.some((it) => (own(it) || done(it)) && overlaps(drawn, it.mp))
          ? 'Нової землі тут немає: уся ця ділянка вже під контролем цієї країни.'
          : 'Намальована ділянка не зачіпає жодного району.');
      }
      const meta = Object.fromEntries(items.map((i) => [i.key, i.meta]));
      return {
        name, owner, controller,
        geometry: fromMP(res.piece),
        changes: res.changes.map((ch) => ({ key: ch.key, kind: ch.kind, geometry: ch.mp ? fromMP(ch.mp) : null, meta: meta[ch.key] })),
      };
    },
    /**
     * Ordinary districts back where the hand-drawn regions of `code` are: each cut district is whole again
     * and goes to whoever holds most of it; the drawn regions lose those districts. Returns the plan to save.
     */
    restoreFor: async (code) => {
      const custom = (state.custom ?? []).filter((c) => c.geometry).map((c) => ({
        id: c.id, note: c.note, mp: toMP(c.geometry), owner: c.owner, controller: c.controller,
      }));
      const mine = custom.filter((c) => (c.owner === code || c.controller === code) && c.note !== 'start');
      if (!mine.length) throw new Error('У цієї країни немає намальованих регіонів.');
      const mineBoxes = mine.map((c) => bbox(c.mp));
      const shapes = state.shapes ?? {};
      const byRegion = {};
      for (const [sid, sh] of Object.entries(shapes)) (byRegion[sh.rid || `_${sh.iso}`] ??= new Set()).add(sid);
      const districts = [];
      for (const [key, sids] of Object.entries(byRegion)) {
        const geo = await loadRegionGeo(key);
        for (const f of geo.features) {
          const sid = f.properties.sid;
          if (!sids.has(sid) || !f.geometry) continue;
          const orig = toMP(f.geometry);
          const ob = bbox(orig);
          if (!mineBoxes.some((b) => hit(b, ob))) continue;
          const o = overrideBySid[sid];
          const sh = shapes[sid];
          districts.push({
            sid, orig, shape: sh.geometry ? toMP(sh.geometry) : null,
            owner: o?.owner ?? f.properties.iso, controller: o?.controller ?? o?.owner ?? f.properties.iso,
            prev: { owner: o?.owner ?? f.properties.iso, controller: o?.controller ?? o?.owner ?? f.properties.iso },
            meta: { name: f.properties.name, iso: f.properties.iso },
          });
        }
      }
      const plan = restorePlan(districts, custom, { focus: new Set(mine.map((c) => c.id)) });
      if (!plan.sectors.length) throw new Error('Регіони цієї країни не перетинають жодного обрізаного району.');
      const bySid = Object.fromEntries(districts.map((d) => [d.sid, d]));
      return {
        sectors: plan.sectors.map((x) => ({ ...x, prev: bySid[x.sid].prev, orig: bySid[x.sid].meta.iso, name: bySid[x.sid].meta.name })),
        custom: plan.customChanges.map((ch) => ({ id: ch.id, geometry: ch.mp ? fromMP(ch.mp) : null })),
      };
    },
    zoomTo: (geom) => {
      const pts = geom.type === 'LineString' ? geom.coordinates
        : (geom.type === 'MultiPolygon' ? geom.coordinates.flat(1) : geom.coordinates).flat(1);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      mapRef.current.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: freeArea(mapRef.current), maxZoom: 9 });
    },
  };

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const onClick = (e) => {
      if (drawActiveRef.current) {
        if (drawModeRef.current === 'polygon' || drawModeRef.current === 'line') {
          setDrawCoords((c) => [...c, [e.lngLat.lng, e.lngLat.lat]]);
        } else if (drawModeRef.current === 'brush' && brushRef.current.fill) fillAt(e.lngLat);
        return;
      }
      const over = map.queryRenderedFeatures(e.point, { layers: ['custom-fill', 'shapes-fill'] })[0];
      const f = over ?? map.queryRenderedFeatures(e.point, { layers: ['sectors-fill'] })[0];
      if (!f) {
        // the district here is too small to be drawn from this far, or was never loaded (no connection): its country is known
        const g = map.queryRenderedFeatures(e.point, { layers: ['far-fill', 'countries-fill'] })[0]?.properties;
        const owner = g && (g.owner ?? latest.current.far.main[g.iso] ?? g.iso);
        if (ADMIN) {
          if (!owner) return;
          if (adminClickRef.current) adminClickRef.current({ owner });
          else if (pickModeRef.current === 'country' && indexRef.current && !e.originalEvent.shiftKey) pickCountry(owner);
          return;
        }
        select(null);
        setSelection(owner ? { custom: { owner, controller: g.controller ?? owner } } : null);
        return;
      }
      if (ADMIN) {
        const p = f.properties;
        const now = latest.current;
        const owner = (p.kind === 'custom' ? p.owner : now.overrides[p.sid]?.owner) ?? p.iso;
        if (adminClickRef.current) { adminClickRef.current({ owner, sid: p.sid, name: p.name }); return; }
        const mode = e.originalEvent.shiftKey ? 'region' : pickModeRef.current;
        if (mode === 'region' && p.rid && indexRef.current) { pickRegion(p.rid); return; }
        if (mode === 'country' && indexRef.current) { pickCountry(owner); return; }
        pickMany([{ sid: String(p.sid), name: p.name, rid: p.rid, iso: p.iso, overlay: !!over, at: [e.lngLat.lng, e.lngLat.lat] }]);
        return;
      }
      if (over) {
        select(null);
        setSelection({ custom: over.properties, sid: over.properties.sid, name: over.properties.name, rid: over.properties.rid });
        return;
      }
      const sid = f.properties.sid;
      select(sid);
      setSelection({ sid, name: f.properties.name, rid: f.properties.rid, iso: f.properties.iso });
    };
    const onMove = (e) => {
      if (drawActiveRef.current) return;
      if (pickModeRef.current === 'box' && !adminClickRef.current) { map.getCanvas().style.cursor = 'crosshair'; return; }
      map.getCanvas().style.cursor = map.queryRenderedFeatures(e.point, { layers: ['sectors-fill', 'countries-fill'] }).length ? 'pointer' : '';
    };
    const onDbl = (e) => {
      if (!drawActiveRef.current) return;
      if (drawModeRef.current === 'brush' || drawModeRef.current === 'freeline') { e.preventDefault(); return; }
      e.preventDefault();
      // the second click of a double click already added a point; drop the duplicate
      setDrawCoords((c) => (c.length > 1 ? c.slice(0, -1) : c));
      setDrawActive(false);
    };
    const onKey = (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName);
      if (!drawActiveRef.current) {
        if (!ADMIN || typing || adminClickRef.current) return; // another tab of the panel uses the clicks
        if (e.key === 'Escape' && pickedRef.current.size) clearPicked();
        else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); undoPicked(); }
        return;
      }
      if (e.key === 'Escape') { setDrawCoords([]); setDrawActive(false); }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !typing) {
        e.preventDefault();
        if (drawModeRef.current === 'brush') undoStroke();
        else if (drawModeRef.current !== 'freeline') setDrawCoords((c) => c.slice(0, -1));
      }
    };

    // ---- brush and hand-drawn line: painting while the mouse button / one finger is down
    let frame = 0;
    const repaint = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; showBrush(); });
    };
    const remember = (b) => {
      b.history.push({ cells: b.cells, size: b.size });
      if (b.history.length > 40) b.history.shift();
    };
    const CELL_PX = 4;
    const paintTo = (lngLat, erase) => {
      const b = brushRef.current;
      const p = [lngLat.lng, lngLat.lat];
      const world = 512 * 2 ** map.getZoom();
      b.size ??= CELL_PX / world;
      const width = Math.min(80, Math.max(1, Math.round(b.px / (b.size * world))));
      stampAlong(b.last ?? p, p, b.size, width, (i, j) => {
        if (erase) b.cells.delete(`${i},${j}`); else b.cells.add(`${i},${j}`);
      });
      b.last = p;
      repaint();
    };
    const fillAt = (lngLat) => {
      const b = brushRef.current;
      const found = b.size ? fillCells(b.cells, cellAt([lngLat.lng, lngLat.lat], b.size)) : { error: 'open' };
      if (found.error) {
        setFillNote({
          painted: 'Тут уже зафарбовано. Натисни всередині контуру.',
          open: 'Контур не замкнутий: домалюй його пензлем і спробуй ще раз.',
          big: 'Ділянка завелика для заливки.',
        }[found.error]);
        return;
      }
      remember(b);
      b.cells = new Set(b.cells);
      for (const key of found) b.cells.add(key);
      showBrush();
    };
    const dragMode = () => (drawActiveRef.current ? drawModeRef.current : null);
    // the first finger of a pinch has already left a mark: take it back
    const cancelStroke = () => {
      const b = brushRef.current;
      if (!b.down) return;
      b.down = false; b.last = null;
      if (dragMode() === 'brush') undoStroke(); else setDrawCoords([]);
    };
    const down = (e) => {
      const mode = dragMode();
      if (mode !== 'brush' && mode !== 'freeline') return;
      if (mode === 'brush' && (brushRef.current.pan || brushRef.current.fill)) return; // the drag moves the map
      const b = brushRef.current;
      if (e.originalEvent.touches && e.originalEvent.touches.length > 1) { cancelStroke(); return; } // two fingers: zoom
      e.preventDefault();
      b.down = true; b.last = null;
      if (mode === 'brush') {
        remember(b);
        // after zooming in, go on with smaller cells, so the pixels stay small on the screen
        const world = 512 * 2 ** map.getZoom();
        let cells = b.cells;
        while (b.size && b.size * world >= 2 * CELL_PX && cells.size < 20000) { cells = splitCells(cells); b.size /= 2; }
        b.cells = cells === b.cells ? new Set(cells) : cells;
      }
      if (mode === 'brush') paintTo(e.lngLat, b.erase || e.originalEvent.button === 2);
      else { setDrawCoords([[e.lngLat.lng, e.lngLat.lat]]); b.lastPx = e.point; }
    };
    const drag = (e) => {
      const b = brushRef.current;
      if (!b.down) return;
      if (e.originalEvent.touches && e.originalEvent.touches.length > 1) { cancelStroke(); return; }
      const mode = dragMode();
      if (mode === 'brush') paintTo(e.lngLat, b.erase || (e.originalEvent.buttons & 2) === 2);
      else if (mode === 'freeline' && Math.hypot(e.point.x - b.lastPx.x, e.point.y - b.lastPx.y) >= 5) {
        b.lastPx = e.point;
        setDrawCoords((c) => [...c, [e.lngLat.lng, e.lngLat.lat]]);
      }
    };
    const up = () => {
      const b = brushRef.current;
      if (!b.down) return;
      b.down = false; b.last = null;
      if (dragMode() === 'freeline') setDrawActive(false); // one stroke makes the line
    };
    const noMenu = (e) => { if (dragMode() === 'brush') e.preventDefault(); }; // right button erases
    map.on('mousedown', down); map.on('touchstart', down);
    map.on('mousemove', drag); map.on('touchmove', drag);
    map.on('mouseup', up); map.on('touchend', up); map.on('touchcancel', up);
    map.getCanvas().addEventListener('contextmenu', noMenu);

    map.on('click', onClick);
    map.on('mousemove', onMove);
    map.on('dblclick', onDbl);
    window.addEventListener('keydown', onKey);
    return () => {
      map.off('click', onClick); map.off('mousemove', onMove); map.off('dblclick', onDbl);
      map.off('mousedown', down); map.off('touchstart', down);
      map.off('mousemove', drag); map.off('touchmove', drag);
      map.off('mouseup', up); map.off('touchend', up); map.off('touchcancel', up);
      map.getCanvas().removeEventListener('contextmenu', noMenu);
      window.removeEventListener('keydown', onKey);
    };
  }, [mapReady, select, pickMany, pickRegion, pickCountry, clearPicked, undoPicked, showBrush, undoStroke]);

  const customById = useMemo(() => new Map((state?.custom ?? []).map((c) => [String(c.id), c])), [state]);
  const pickedInfo = useMemo(() => [...pickedRef.current.values()].map((p) => {
    const piece = customById.get(String(p.sid));
    if (piece) return { ...p, owner: piece.owner, controller: piece.controller };
    const o = overrideBySid[p.sid];
    const owner = o?.owner ?? p.iso;
    return { ...p, owner, controller: o?.controller ?? owner };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [pickedVersion, overrideBySid, state]);

  // yellow outline for picked regions that come from the overlay (tile districts use feature-state)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !state) return;
    const feats = [];
    const overlayGeom = (sid) => state.custom?.find((c) => String(c.id) === String(sid))?.geometry
      ?? state.shapes?.[sid]?.geometry;
    for (const p of pickedRef.current.values()) {
      if (!p?.overlay) continue;
      const g = overlayGeom(p.sid);
      if (g) feats.push({ type: 'Feature', geometry: g, properties: {} });
    }
    // a hand-drawn or reshaped district clicked on the public map
    if (selection?.custom) {
      const g = overlayGeom(selection.sid);
      if (g) feats.push({ type: 'Feature', geometry: g, properties: { sel: 1 } });
    }
    map.getSource('picked').setData({ type: 'FeatureCollection', features: feats });
  }, [pickedVersion, state, mapReady, selection]);

  const close = useCallback(() => { select(null); setSelection(null); }, [select]);

  /** Shows a country found by name: its card and its place on the map. */
  const showCountry = (code) => {
    const c = state.countries[code];
    setMenu('');
    if (!c) return;
    select(null);
    if (!ADMIN) setSelection({ iso: code });
    const map = mapRef.current;
    if (c.label) {
      const phone = map.getContainer().clientWidth <= 640;
      map.flyTo({ center: c.label, zoom: Math.max(4.2, Math.min(map.getZoom(), 6)), duration: 900,
        offset: phone ? [0, -map.getContainer().clientHeight * 0.18] : [ADMIN ? 170 : 0, 0] });
    }
  };
  const countryList = useMemo(() => Object.values(state?.countries ?? {}).filter((c) => c.is_active !== false)
    .sort((a, b) => countryName(a, lang).localeCompare(countryName(b, lang), lang)), [state, lang]);

  // Escape and a click outside close the open menu; Escape also closes the country card
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (menu) setMenu(''); else if (!ADMIN) close();
    };
    const onDown = (e) => { if (menu && !e.target.closest?.('.menu-wrap')) setMenu(''); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('pointerdown', onDown); };
  }, [menu, close]);

  let info = null;
  if (selection && state) {
    const o = selection.custom ?? (selection.sid ? overrideBySid[selection.sid] : null);
    const ownerCode = o?.owner ?? selection.iso;
    const controllerCode = o?.controller ?? ownerCode;
    info = {
      sector: selection.name,
      region: state.regions[selection.rid],
      owner: state.countries[ownerCode] ?? { code: ownerCode, name_uk: ownerCode, name_en: ownerCode },
      controller: controllerCode !== ownerCode ? state.countries[controllerCode] ?? { code: controllerCode } : null,
    };
  }

  return (
    <div className={`app${ADMIN ? ' is-admin' : ''}`}>
      <div ref={container} className="map" />
      <header className="toolbar">
        <div className="brand">
          <strong>{t.title} <em className="beta" title={t.beta}>beta</em></strong>
          <span>{ADMIN ? 'Адмінка' : t.subtitle}</span>
        </div>
        <div className="select ally">
          <select value={alliance} onChange={(e) => setAlliance(e.target.value)} aria-label={t.alliance} title={t.alliance}>
            <option value="">{t.allAlliances}</option>
            {state?.alliances.map((a) => (
              <option key={a.id} value={a.id}>{lang === 'en' ? a.name_en : a.name_uk}</option>
            ))}
          </select>
          <Icon name="chevron" size={16} />
        </div>
        <div className="select maptype">
          <select value={mapType} onChange={(e) => setMapType(e.target.value)} aria-label={t.mapType} title={t.mapType}>
            <option value="political">{t.typePolitical}</option>
            <option value="relief">{t.typeRelief}</option>
            <option value="satellite">{t.typeSatellite}</option>
          </select>
          <Icon name="chevron" size={16} />
        </div>
        <div className="tools">
          <div className="menu-wrap">
            <button className={`tool${menu === 'find' ? ' open' : ''}`} onClick={() => setMenu((m) => (m === 'find' ? '' : 'find'))}
              disabled={!mapReady || !state} title={t.find} aria-label={t.find} aria-expanded={menu === 'find'}>
              <Icon name="search" />
            </button>
            {menu === 'find' && (
              <div className="menu find-menu">
                <CountryPicker countries={countryList} value="" onChange={showCountry} lang={lang} autoFocus />
              </div>
            )}
          </div>
          <button className={`tool${roads ? ' on' : ''}`} onClick={() => setRoads((r) => !r)} title={t.roadsHint}
            aria-pressed={roads} aria-label={t.roadsHint}><Icon name="roads" off={!roads} /></button>
          <button className={`tool${rails ? ' on' : ''}`} onClick={() => setRails((r) => !r)} title={t.railsHint}
            aria-pressed={rails} aria-label={t.railsHint}><Icon name="rails" off={!rails} /></button>
          <div className="menu-wrap">
            <button className={`tool${menu === 'shot' ? ' open' : ''}`} onClick={() => setMenu((m) => (m === 'shot' ? '' : 'shot'))}
              disabled={shotBusy || !mapReady} title={t.saveImage} aria-label={t.saveImage} aria-expanded={menu === 'shot'}>
              <Icon name="camera" />
            </button>
            {menu === 'shot' && (
              <div className="menu shot-menu">
                <button onClick={() => saveImage('view')}><strong>{t.saveView}</strong><span>{t.saveViewHint}</span></button>
                <button onClick={() => saveImage('world')}><strong>{t.saveWorld}</strong><span>{t.saveWorldHint}</span></button>
              </div>
            )}
          </div>
        </div>
        <div className="lang" role="group" aria-label="Мова / Language">
          {['uk', 'en'].map((l) => (
            <button key={l} className={l === lang ? 'on' : ''} aria-pressed={l === lang} onClick={() => setLang(l)}>{l === 'uk' ? 'UA' : 'EN'}</button>
          ))}
        </div>
      </header>
      {!mapReady || (!state && !loadError) ? <div className="busy"><i />{t.loading}</div>
        : shotBusy && <div className="busy"><i />{t.saving}</div>}
      {offline && (
        <div className="offline" role="status">{t.offline} {new Date(state.offlineSince).toLocaleString(lang === 'en' ? 'en-GB' : 'uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
          <button className="link" onClick={reload}>{t.retry}</button></div>
      )}
      {(shotError || loadError) && (
        <div className="load-error" role="alert">{shotError || loadError}
          <button onClick={() => { setShotError(''); setLoadError(''); }} aria-label={t.close}><Icon name="close" size={16} /></button>
        </div>
      )}
      {!ADMIN && info && <InfoPanel info={info} countries={state.countries} alliances={state.alliances} lang={lang} t={t}
        onClose={close} onCountry={showCountry} />}
      {ADMIN && state && mapReady && (
        <Admin state={state} pickedInfo={pickedInfo} lang={lang}
          onChanged={reload} draw={draw} clickRef={adminClickRef} selection={{
            mode: pickMode, setMode: (m) => { pickModeRef.current = m; setPickMode(m); },
            clear: clearPicked, undo: undoPicked, canUndo: pickHistoryRef.current.length > 0, drop: pickMany,
            region: pickRegion, country: pickCountry, show: showDistricts, goTo: showCountry,
          }} />
      )}
      <div className="credit">
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap</a>
        {mapType === 'satellite' && <a href="https://s2maps.eu" target="_blank" rel="noopener noreferrer">© EOX</a>}
      </div>
      {!ADMIN && (
        <div className="support menu-wrap">
          <button className={menu === 'support' ? 'open' : ''} onClick={() => setMenu((m) => (m === 'support' ? '' : 'support'))}
            title={t.support} aria-label={t.support} aria-expanded={menu === 'support'}><Icon name="heart" size={17} />{t.supportShort}</button>
          {menu === 'support' && <Support t={t} />}
        </div>
      )}
      <AskHost />
    </div>
  );
}
