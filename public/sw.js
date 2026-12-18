/* OpenChan service worker — app shell + image cache-first layer. */
const VERSION = 'openchan-v3';
const SHELL_CACHE = `${VERSION}-shell`;
const ASSET_CACHE = `${VERSION}-assets`;
const IMAGE_CACHE = `${VERSION}-images`;
const IMAGE_CACHE_MAX = 900;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(['./', './index.html', './favicon.svg', './manifest.webmanifest']).catch(() => {}))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => !key.startsWith(VERSION))
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isImageRequest(url) {
  return url.pathname === '/api/img' || url.pathname.endsWith('/api/img');
}

async function trimImageCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= IMAGE_CACHE_MAX) return;
    const remove = keys.slice(0, keys.length - IMAGE_CACHE_MAX);
    await Promise.all(remove.map((key) => cache.delete(key)));
  } catch {
    // ignore
  }
}

async function imageCacheFirst(request) {
  const cache = await caches.open(IMAGE_CACHE);
  const hit = await cache.match(request);
  if (hit) {
    // Serve immediately; refresh in the background only if it is old.
    return hit;
  }
  const res = await fetch(request);
  if (res && (res.ok || res.type === 'opaque')) {
    cache.put(request, res.clone()).then(() => trimImageCache(cache)).catch(() => {});
  }
  return res;
}

async function staticCacheFirst(request) {
  const cache = await caches.open(ASSET_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res && res.ok) cache.put(request, res.clone()).catch(() => {});
  return res;
}

async function navigationNetworkFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await fetch(request);
    if (res && res.ok) cache.put('./index.html', res.clone()).catch(() => {});
    return res;
  } catch {
    const cached = (await cache.match('./index.html')) || (await cache.match('./'));
    if (cached) return cached;
    throw new Error('offline');
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Remote image relay: cache-first, immutable.
  if (isImageRequest(url)) {
    event.respondWith(
      imageCacheFirst(request).catch(() => fetch(request)),
    );
    return;
  }

  // Leave all other API calls to the network.
  if (url.pathname.startsWith('/api/')) return;

  // Bundled static assets (hashed by Vite) — cache-first.
  if (url.pathname.startsWith('/assets/') || /\.(?:woff2?|ttf|otf|png|jpe?g|svg|webp|ico|css|js)$/i.test(url.pathname)) {
    event.respondWith(staticCacheFirst(request).catch(() => fetch(request)));
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(navigationNetworkFirst(request));
  }
});
