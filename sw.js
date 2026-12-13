// Offline support: cache the whole app so it opens and works without internet.
// Data lives in the browser (IndexedDB), so sales keep working offline.
const VERSION = 'p3d-licence-2';
const FILES = [
  './',
  './css/styles.css',
  './css/layout-v29.css',
  './css/smooth.css',
  './css/flyout.css',
  './css/till.css',
  './css/video-layout.css',
  './css/invoices.css',
  './js/shelf-flyout.js',
  './js/motion.js',
  './js/lazy3d.js',
  './vendor/gsap.min.js',
  './vendor/Flip.min.js',
  './vendor/lenis.min.js',
  './fonts/outfit-latin.woff2',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-192.png',
  './icons/maskable-512.png',
  './img/packs/p02.jpg',
  './img/packs/p03.jpg',
  './img/packs/p04.jpg',
  './img/packs/p05.jpg',
  './img/packs/p06.jpg',
  './img/packs/p08.jpg',
  './img/packs/p09.jpg',
  './img/packs/p11.jpg',
  './img/packs/p12.jpg',
  './img/packs/p14.jpg',
  './img/packs/p15.jpg',
  './img/packs/p16.jpg',
  './img/packs/q03.jpg',
  './img/packs/q05.jpg',
  './img/packs/q06.jpg',
  './img/packs/q08.jpg',
  './img/packs/q09.jpg',
  './img/packs/q11.jpg',
  './img/packs/q12.jpg',
  './img/packs/q13.jpg',
  './img/packs/q14.jpg',
  './img/packs/q15.jpg',
  './img/packs/q16.jpg',
  './img/packs/q17.jpg',
  './img/packs/q18.jpg',
  './img/packs/q19.jpg',
  './img/packs/q20.jpg',
  './img/packs/q21.jpg',
  './img/packs/q22.jpg',
  './index.html',
  './js/app.js',
  './js/account-ui.js',
  './js/cloud.js',
  './js/cloud-config.js',
  './js/cloud-sql.js',
  './js/backup.js',
  './js/cash.js',
  './js/customers.js',
  './js/dash2.js',
  './js/dialogs.js',
  './js/moh.js',
  './js/photo-scan.js',
  './js/photo-build.js',
  './js/boot.js',
  './js/gs1.js',
  './js/i18n.js',
  './js/importer.js',
  './js/invoice.js',
  './js/invoice-ocr.js',
  './js/invoice-parse.js',
  './js/labels.js',
  './js/layout-editor.js',
  './js/layout-video.js',
  './js/orders.js',
  './js/packages3d.js',
  './js/quick.js',
  './js/receipt.js',
  './js/returns.js',
  './js/sample-data.js',
  './js/scanner.js',
  './js/scene3d.js',
  './js/shelves.js',
  './js/staff.js',
  './js/store.js', './js/licence.js', './js/licence-config.js', './js/licence-verify.js', './js/make-trial.js', './css/make-trial.css', './make-trial.html',
  './js/sync-ui.js',
  './js/sync.js',
  './js/themes.js',
  './js/ui.js',
  './js/views.js',
  './manifest.webmanifest',
  './vendor/JsBarcode.min.js',
  './vendor/OrbitControls.js',
  './vendor/qrcode.mjs',
  './vendor/three.module.js',
  './vendor/xlsx.min.js',
  './vendor/zxing.min.js',
];

self.addEventListener('install', (e) => {
  // One optional file missing must not block the whole offline cache. Cache what
  // is there, report the rest, and still activate this version. cache: 'reload'
  // skips the browser's HTTP cache, so an update never picks up an old copy.
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    const results = await Promise.allSettled(FILES.map((f) => c.add(new Request(f, { cache: 'reload' }))));
    const failed = FILES.filter((f, i) => results[i].status === 'rejected');
    if (failed.length) console.warn(`Offline cache: ${failed.length} file(s) could not be cached`, failed);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Network first, cache as fallback. If the network is very slow (weak signal),
// the cached copy is used after a few seconds so the till still opens.
// Never hand respondWith an undefined or rejected value: a failed network fetch
// with no cached copy still answers, with a small offline page or an empty 504.
function offlineResponse(req) {
  if (req.mode === 'navigate') {
    return new Response('<!doctype html><meta charset="utf-8"><title>Offline</title><p>This page is not saved on the device yet. Reconnect once, then it will open offline.</p>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  return new Response('', { status: 504, statusText: 'Offline' });
}
// When the page itself came from the cache (offline, or the network was too
// slow), its code must come from the cache too. Before, each file raced the
// network on its own, so a cached page could start with some new files and some
// old ones, and an import between two versions stops the app from starting.
let cachedPageUntil = 0;
function networkFirst(req, key = req, { page = false } = {}) {
  if (!page && Date.now() < cachedPageUntil) {
    return caches.match(key).then((hit) => hit || fetch(req)).catch(() => offlineResponse(req));
  }
  if (page) cachedPageUntil = 0;
  let fromCache = false;
  const net = fetch(req).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(key, copy)); }
    return r;
  });
  const cached = () => caches.match(key).then((hit) => { if (hit) fromCache = true; return hit; });
  const slow = new Promise((res) => setTimeout(res, 4000)).then(cached).then((hit) => hit || net);
  return Promise.race([net.catch(cached), slow]).then((r) => {
    if (page && fromCache) cachedPageUntil = Date.now() + 60e3;
    return r || offlineResponse(req);
  }, () => offlineResponse(req));
}

// The page and its own code (js/, css/) are always fetched together from the
// network when online, so a new page never runs with old code after an update.
// Libraries, pictures and icons rarely change: cache first.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    const navKey = url.pathname.endsWith('/make-trial.html') ? './make-trial.html' : './';
    e.respondWith(networkFirst(e.request, navKey, { page: true }));
    return;
  }
  if (/\/(js|css)\/[^/]+$/.test(url.pathname) || url.pathname.endsWith('.webmanifest')) { e.respondWith(networkFirst(e.request)); return; }
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); } return r; })).catch(() => offlineResponse(e.request)));
});
