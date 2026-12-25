// PolitDS Interactive Map: opens the site without a connection. Built by vite.config.js, which fills in the two lines below.
const VERSION = '__VERSION__';
const FILES = __FILES__;
// Here only the site's own files, the base map's style and its fonts. The map tiles are kept by tiles.js and the
// last state of the map by state.js. The database, sign-in and *.pmtiles are never touched by this file.
const SHELL = `politds-site-${VERSION}`;
const EXTRA = 'politds-base-v1';
const FONTS = ['0-255', '256-511', '1024-1279'].map((r) => `https://tiles.openfreemap.org/fonts/Noto%20Sans%20Bold/${r}.pbf`);
const STYLE = 'https://tiles.openfreemap.org/styles/positron';
const HOME = new URL('./', self.location).href;

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const shell = await caches.open(SHELL);
    await shell.addAll(FILES.map((f) => new Request(new URL(f, HOME), { cache: 'reload' })));
    const extra = await caches.open(EXTRA);
    await Promise.allSettled([STYLE, ...FONTS].map((u) => extra.add(u)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('politds-site-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

/** From the network; when it fails or is slow, the copy. */
async function networkFirst(request, cacheName, key, ms) {
  const cache = await caches.open(cacheName);
  const copy = await cache.match(key);
  const net = fetch(request);
  if (!copy) return net;
  const slow = new Promise((resolve) => setTimeout(() => resolve(null), ms));
  try {
    const res = await Promise.race([net, slow]);
    if (res && (res.ok || res.type === 'opaque' || res.type === 'opaqueredirect' || res.status === 404)) return res;
  } catch { /* no connection */ }
  net.catch(() => {});
  return copy;
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) cache.put(request, res.clone()).catch(() => {});
  return res;
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') {
    if (url.href.startsWith(HOME)) e.respondWith(networkFirst(request, SHELL, HOME, 4000));
    return;
  }
  if (url.href.startsWith(HOME)) {
    const path = url.href.slice(HOME.length);
    if (path.startsWith('assets/')) e.respondWith(cacheFirst(request, SHELL)); // names change with the content
    else if (path.startsWith('data/far/')) e.respondWith(cacheFirst(request, SHELL));
    else if (path === 'data/counts.json') e.respondWith(networkFirst(request, SHELL, request, 4000));
    return;
  }
  if (url.host === 'tiles.openfreemap.org' && url.pathname.startsWith('/fonts/')) e.respondWith(cacheFirst(request, EXTRA));
  else if (request.url === STYLE) e.respondWith(networkFirst(request, EXTRA, STYLE, 4000));
});
