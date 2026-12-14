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
  const url = new URL(event.request.url);
  const page = event.request.mode === 'navigate' &&
    [here('./'), here('./index.html')].includes(url.origin + url.pathname);
  if (event.request.method !== 'GET' || (!page && !allowed.has(url.href))) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(page ? here('./') : event.request) ?? fetch(event.request);
  })());
});
