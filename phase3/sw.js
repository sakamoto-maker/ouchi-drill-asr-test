const CACHE = 'ouchi-asr-phase3-static-v3';
const scope = self.registration.scope;
const assets = new Set([
  './', './index.html', './scoring.mjs', './inference-entry.mjs', '../style.css', '../app.mjs?phase3=3', '../core.mjs', '../inference.mjs?phase3=3',
  '../vendor/transformers.min.js', '../phase2/ort-wasm-simd-threaded.jsep.mjs',
  '../phase2/ort-wasm-simd-threaded.jsep.wasm',
].map(path => new URL(path, scope).href));

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  for (const url of assets) await cache.add(new Request(url, { cache: 'reload' }));
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !assets.has(event.request.url)) return;
  event.respondWith((async () => (await (await caches.open(CACHE)).match(event.request)) || fetch(event.request))());
});
