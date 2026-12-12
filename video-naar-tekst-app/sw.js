// Service worker: keeps the app working offline and receives videos shared from the gallery.
const VERSION = 'vnt-v1';
const SHELL = [
  './', 'index.html', 'app.css', 'app.js', 'worker.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png',
  'lib/transformers.min.js', 'lib/ort-wasm-simd-threaded.jsep.mjs', 'lib/ort-wasm-simd-threaded.jsep.wasm',
];
const KEEP = [VERSION, 'transformers-cache', 'vnt-share'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => !KEEP.includes(k)).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // model downloads go straight to the network

  // Share target: a video shared to this app from another app (e.g. the gallery).
  if (req.method === 'POST' && url.pathname.endsWith('/share')) {
    e.respondWith((async () => {
      try {
        const form = await req.formData();
        const f = form.get('video');
        if (f && f.size) {
          const c = await caches.open('vnt-share');
          await c.put('shared', new Response(f, { headers: { 'content-type': f.type || 'video/mp4', 'x-name': encodeURIComponent(f.name || 'gedeelde video') } }));
        }
      } catch (err) {}
      return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
    })());
    return;
  }

  if (req.method !== 'GET') return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req))
  );
});
