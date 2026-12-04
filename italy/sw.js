// Keeps a copy of the app and the sealed itinerary on the phone, so it opens without a signal.
// Network first (so changes show up straight away), saved copy if the network is slow or missing.
const CACHE = 'itinerary-v1';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'trip.enc.json', 'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(new URL('./', location).pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = url.pathname.endsWith('/') ? new URL('index.html', url).href : url.origin + url.pathname;
    try {
      const fresh = await Promise.race([
        fetch(e.request, { cache: 'no-store' }),
        new Promise((_, no) => setTimeout(() => no(new Error('slow')), 4000)),
      ]);
      if (fresh.ok) cache.put(key, fresh.clone());
      return fresh;
    } catch {
      return (await cache.match(key)) || (await cache.match(new URL('index.html', location).href)) || Response.error();
    }
  })());
});
