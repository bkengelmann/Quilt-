const CACHE = 'selvage-v3-2026-12-29';
const FILES = ['./', 'index.html', 'style.css?v=3', 'model.js?v=3', 'app.js?v=3', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first so updates arrive; the cache covers offline use.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(quick(fetch(e.request), e.request, CACHE).then((r) => {
    const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))));
});

// Weak signal: if the network has not answered in 2.5 s, open the saved copy now
// and let the network finish in the background so the next launch has the update.
const QUICK_MS = 2500;
let slowAt = 0; // when the network last fell behind; files right after it come from the saved copy too
function quick(p, req, name) {
  if (new URL(req.url).origin !== self.location.origin) return p;
  const saved = () => caches.match(req, { ignoreSearch: true })
    .then(m => m || (req.mode === 'navigate' ? caches.match('index.html') : null));
  return new Promise((ok, no) => {
    let done = false;
    const use = m => { if (m && !done) { done = true; slowAt = Date.now(); ok(m); } };
    const t = setTimeout(() => saved().then(use), Date.now() - slowAt < 15000 ? 0 : QUICK_MS);
    p.then(r => { clearTimeout(t); if (!done) { done = true; ok(r); } else if (r && r.ok) caches.open(name).then(c => c.put(req, r)); },
      err => { clearTimeout(t); if (!done) { done = true; no(err); } });
  });
}
