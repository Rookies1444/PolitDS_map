// Loading the map tiles (sectors.pmtiles) faster.
//
// GitHub Pages sends each tile as a piece of one big file, and the browser does not keep those pieces,
// so every zoom out and in again downloaded the same tiles again. Here:
// - tiles stay in memory for the whole visit (zooming back is instant);
// - tiles of the far zooms are also kept in the browser's storage, so the next visit starts at once
//   (and works without a connection);
// - while the user looks at the map, the next zoom of what is on screen is fetched in advance,
//   and the whole world down to zoom 4 is fetched in the background after the first load.
import { PMTiles } from 'pmtiles';

const MEMORY_LIMIT = 150 * 1024 * 1024; // bytes of tiles kept in memory
const STORE_UP_TO_ZOOM = 6;              // tiles up to this zoom are also stored between visits
const WORLD_UP_TO_ZOOM = 4;              // prefetched for the whole world after the first load
const PARALLEL = 4;

export function createTileLoader(url, { cacheName = 'politds-tiles' } = {}) {
  let pm = new PMTiles(url);
  const memory = new Map(); // "z/x/y" -> Promise<Uint8Array>, oldest first
  let memoryBytes = 0;
  let store = null;

  // The header (what is in the file) is kept too: without a connection the stored tiles are found with it
  const HEADER_KEY = `https://politds.tiles/${cacheName}-header`;
  async function readHeader() {
    try {
      const h = await pm.getHeader();
      caches.open('politds-tile-headers').then((c) => c.put(HEADER_KEY, new Response(JSON.stringify(h)))).catch(() => {});
      return h;
    } catch (e) {
      const saved = await caches.open('politds-tile-headers').then((c) => c.match(HEADER_KEY)).catch(() => null);
      if (!saved) throw e;
      return saved.json();
    }
  }

  const header = readHeader().then(async (h) => {
    try {
      // a new map build gets a new store; the old one is removed
      const name = `${cacheName}-${h.tileDataLength}-${h.numTileContents}`;
      store = await caches.open(name);
      for (const key of await caches.keys()) if (key.startsWith(`${cacheName}-`) && key !== name) caches.delete(key);
    } catch {
      store = null; // private mode or an old browser: memory only
    }
    return h;
  });

  const storeKey = (k) => `https://politds.tiles/${k}`;

  async function fetchTile(z, x, y, k) {
    const h = await header;
    if (store && z <= STORE_UP_TO_ZOOM) {
      const hit = await store.match(storeKey(k)).catch(() => null);
      if (hit) return new Uint8Array(await hit.arrayBuffer());
    }
    if (z < h.minZoom || z > h.maxZoom) return new Uint8Array();
    let resp;
    try {
      resp = await pm.getZxy(z, x, y);
    } catch (e) {
      pm = new PMTiles(url); // it remembers a failed read; start clean for when the connection is back
      throw e;
    }
    const data = resp ? new Uint8Array(resp.data) : new Uint8Array();
    if (store && z <= STORE_UP_TO_ZOOM) store.put(storeKey(k), new Response(data)).catch(() => {});
    return data;
  }

  function get(z, x, y) {
    const k = `${z}/${x}/${y}`;
    let p = memory.get(k);
    if (p) { // keep recently used tiles at the end
      memory.delete(k);
      memory.set(k, p);
      return p;
    }
    p = fetchTile(z, x, y, k).then((data) => {
      memoryBytes += data.byteLength;
      while (memoryBytes > MEMORY_LIMIT && memory.size > 1) {
        const [oldKey, oldP] = memory.entries().next().value;
        memory.delete(oldKey);
        oldP.then((d) => { memoryBytes -= d.byteLength; });
      }
      return data;
    });
    p.catch(() => memory.delete(k)); // a failed download is tried again next time
    memory.set(k, p);
    return p;
  }

  /** MapLibre protocol handler for pmtiles:// URLs */
  async function protocol(params) {
    if (params.type === 'json') {
      const h = await header;
      return {
        data: {
          tiles: [`${params.url}/{z}/{x}/{y}`],
          minzoom: h.minZoom,
          maxzoom: h.maxZoom,
          bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat],
        },
      };
    }
    const m = params.url.match(/\/(\d+)\/(\d+)\/(\d+)$/);
    if (!m) throw new Error('Invalid pmtiles tile URL');
    // the original bytes are shared with MapLibre's worker, so hand it a copy
    return { data: (await get(+m[1], +m[2], +m[3])).slice() };
  }

  // ---------- fetching in advance ----------
  let queue = [];
  let running = 0;
  function pump() {
    while (running < PARALLEL && queue.length) {
      const [z, x, y] = queue.shift();
      running++;
      get(z, x, y).catch(() => {}).finally(() => { running--; pump(); });
    }
  }
  function prefetch(tiles, first = false) {
    const fresh = tiles.filter(([z, x, y]) => !memory.has(`${z}/${x}/${y}`));
    queue = first ? [...fresh, ...queue] : [...queue, ...fresh];
    pump();
  }

  const lon2x = (lon, n) => Math.floor(((lon + 180) / 360) * n);
  const lat2y = (lat, n) => {
    const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  };

  /** The world down to zoom 4, in the background. */
  function prefetchWorld() {
    header.then((h) => {
      const tiles = [];
      for (let z = h.minZoom; z <= Math.min(WORLD_UP_TO_ZOOM, h.maxZoom); z++) {
        const n = 2 ** z;
        for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) tiles.push([z, x, y]);
      }
      prefetch(tiles);
    });
  }

  /** The next zoom of what is on screen now: zooming in shows the districts at once. */
  function prefetchNextZoom(map) {
    header.then((h) => {
      const z = Math.min(Math.floor(map.getZoom()) + 1, h.maxZoom);
      const n = 2 ** z;
      const b = map.getBounds();
      const x0 = Math.max(0, lon2x(b.getWest(), n)), x1 = Math.min(n - 1, lon2x(b.getEast(), n));
      const y0 = Math.max(0, lat2y(b.getNorth(), n)), y1 = Math.min(n - 1, lat2y(b.getSouth(), n));
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) return; // too many: the world prefetch covers far zooms
      const tiles = [];
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push([z, x, y]);
      prefetch(tiles, true);
    });
  }

  return { protocol, prefetchWorld, prefetchNextZoom };
}
