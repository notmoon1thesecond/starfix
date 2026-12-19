// Offline: cache the whole app (≈ 1 MB incl. star catalog) on first visit. After that, serve from cache
// instantly and refresh the cache in the background when there is a network (stale-while-revalidate),
// so updates arrive on the next launch and the app never waits on the network in the field.
const VERSION = 'starfix-v5';
const ASSETS = [
  './', 'index.html', 'style.css', 'app.js', 'worker.js', 'manifest.webmanifest',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'data/stars.json',
  'lib/astro.js', 'lib/detect.js', 'lib/linalg.js', 'lib/locate.js', 'lib/pipeline.js', 'lib/plate.js', 'lib/session.js', 'lib/sim.js',
  'lib/streaks.js', 'lib/sats.js', 'data/sats-demo.tle',
  'vendor/astronomy.js', 'vendor/exifr.js',
  'vendor/satellite/index.js', 'vendor/satellite/constants.js', 'vendor/satellite/ext.js', 'vendor/satellite/io.js', 'vendor/satellite/propagation.js',
  ...['SatRec', 'check-for-decay', 'dpper', 'dscom', 'dsinit', 'dspace', 'gstime', 'initl', 'propagate', 'sgp4', 'sgp4init'].map((f) => `vendor/satellite/propagation/${f}.js`),
];
// satellite elements live in their own cache (written by the worker), so app updates never wipe them
const KEEP = (k) => k === VERSION || !k.startsWith('starfix-v');
self.addEventListener('install', (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => !KEEP(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;   // CelesTrak etc.: straight to network
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request).then((res) => { if (res.ok && new URL(e.request.url).origin === location.origin) cache.put(e.request, res.clone()); return res; });
    if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
    return fresh;
  }));
});
