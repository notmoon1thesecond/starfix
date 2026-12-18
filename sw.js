// Offline: cache the whole app (≈ 1 MB incl. star catalog) on first visit. After that, serve from cache
// instantly and refresh the cache in the background when there is a network (stale-while-revalidate),
// so updates arrive on the next launch and the app never waits on the network in the field.
const VERSION = 'starfix-v3';
const ASSETS = [
  './', 'index.html', 'style.css', 'app.js', 'worker.js', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'data/stars.json',
  'lib/astro.js', 'lib/detect.js', 'lib/linalg.js', 'lib/locate.js', 'lib/pipeline.js', 'lib/plate.js', 'lib/session.js', 'lib/sim.js',
  'vendor/astronomy.js', 'vendor/exifr.js',
];
self.addEventListener('install', (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request).then((res) => { if (res.ok && new URL(e.request.url).origin === location.origin) cache.put(e.request, res.clone()); return res; });
    if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
    return fresh;
  }));
});
