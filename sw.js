const CACHE = 'ouchi-ipad-asr-app-20261211-v2';
const root = self.registration.scope;
const files = [
  './', './index.html', './style.css', './app.mjs', './core.mjs', './inference.mjs',
  './vendor/transformers.min.js', './vendor/ort-wasm-simd-threaded.jsep.mjs',
  './vendor/ort-wasm-simd-threaded.jsep.wasm',
].map(path => new URL(path, root).href);
const allowed = new Set(files);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Sequential fetching avoids buffering all static files at once.
    for (const url of files) {
      // The vendor versions are pinned. Reuse this release's existing runtime assets.
      const existing = url.startsWith(new URL('./vendor/', root).href)
        ? await caches.match(url, { cacheName: 'ouchi-ipad-asr-app-20261210-v1' })
        : undefined;
      if (existing) await cache.put(url, existing);
      else await cache.add(new Request(url, { cache: 'reload' }));
    }
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !allowed.has(event.request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(event.request) || fetch(event.request);
  })());
});
