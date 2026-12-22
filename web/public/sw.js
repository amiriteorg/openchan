/*
 * openchan's service worker. Two jobs: the app opens without a connection (or while the
 * server restarts), and an open tab keeps the pieces of the version it started with.
 * It touches only the app page and its hashed files; pictures, searches, boards and
 * accounts go straight to the network and the browser's own cache.
 */
const SHELL = 'oc-shell-1';
const PARTS = 'oc-parts-1';

self.addEventListener('install', (e) => {
  // pictures and searches never pass through here: where the browser can be told so, they
  // don't wait for this worker to wake up either
  if (e.addRoutes) {
    const direct = ['/api/*', '/file/*', '/auth/*'].map((pathname) => ({ condition: { urlPattern: new URLPattern({ pathname }) }, source: 'network' }));
    e.waitUntil(Promise.resolve(e.addRoutes(direct)).catch(() => {}));
  }
  e.waitUntil(caches.open(SHELL).then((c) => c.add(new Request('/', { cache: 'reload' }))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== SHELL && k !== PARTS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function page(req) {
  const c = await caches.open(SHELL);
  const net = fetch(req).then((r) => {
    if (r.ok && (r.headers.get('content-type') || '').includes('text/html')) void c.put('/', r.clone());
    return r;
  });
  // the newest version when it answers in good time, the last one otherwise
  const late = new Promise((r) => setTimeout(r, 2500, null));
  const first = await Promise.race([net.catch(() => null), late]);
  if (first && first.status < 500) return first;
  return (await c.match('/')) || net;
}

async function part(req) {
  const c = await caches.open(PARTS);
  const hit = await c.match(req);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok) {
    void c.put(req, r.clone()).then(async () => {
      // old versions' pieces go, oldest first
      const ks = await c.keys();
      for (const k of ks.slice(0, Math.max(0, ks.length - 160))) await c.delete(k);
    });
  }
  return r;
}

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (e.request.mode === 'navigate' && u.pathname === '/') e.respondWith(page(e.request));
  else if (u.pathname.startsWith('/_/') && /-[\w-]{6,}\.(js|css|woff2)$/.test(u.pathname)) e.respondWith(part(e.request));
});
