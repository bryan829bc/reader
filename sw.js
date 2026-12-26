/* 朗讀 Reader service worker: app works offline; books and audio live in IndexedDB. */
const CACHE = 'reader-v2.5.0';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'extract.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  'vendor/pdf.min.js', 'vendor/pdf.worker.min.js', 'vendor/jszip.min.js', 'vendor/Readability.js'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('reader-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;               // TTS server calls go straight to network
  if (req.mode === 'navigate') {                            // page: network first so updates arrive, cache when offline
    e.respondWith(fetch(req, { cache: 'no-cache' }).then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put('index.html', cp)); return r; })
      .catch(() => caches.match('index.html')));
    return;
  }
  if (url.pathname.endsWith('/version.json')) return;     // always ask the site
  // the app's own files: network first (so a new version arrives at once), saved copy when offline or slow
  if (/\/(app\.js|extract\.js|style\.css|manifest\.webmanifest)$/.test(url.pathname)) {
    e.respondWith(new Promise(resolve => {
      let done = false;
      const fromCache = () => caches.match(req, { ignoreSearch: true }).then(h => h || fetch(req));
      const t = setTimeout(() => { if (!done) { done = true; resolve(fromCache()); } }, 4000);
      fetch(req, { cache: 'no-cache' }).then(r => {
        if (r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(req, cp)); }
        if (!done) { done = true; clearTimeout(t); resolve(r); }
      }).catch(() => { if (!done) { done = true; clearTimeout(t); resolve(fromCache()); } });
    }));
    return;
  }
  // other files: cache first, then network (OCR files are cached the first time they are used)
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(r => {
    if (r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(req, cp)); }
    return r;
  })));
});
