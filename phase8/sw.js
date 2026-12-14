import { cacheName, here, program, shell } from './manifest.mjs';

const allowed = new Set([...shell, ...program].map(here));
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    for (const path of shell) {
      await cache.add(new Request(here(path), { cache: 'reload', credentials: 'omit' }));
    }
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !allowed.has(event.request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(event.request) ?? fetch(event.request);
  })());
});
