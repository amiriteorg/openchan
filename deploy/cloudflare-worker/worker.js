// OpenChan edge: ochan.app / openchan.app → Workers VPC (Cloudflare Tunnel) →
// openchan-gate (Rust) → jschan.
//
// Privacy: the client IP never leaves this Worker. It is reduced to two keyed
// hashes — x-client-cell (the /24 or /48 network) and x-client-id (the address)
// — which openchan-gate folds into a pseudonymous IPv6 for jschan's bans and
// rate limits. Tor exits (cf-ipcountry T1) are flagged so jschan applies its
// block-bypass captcha. All other CF client headers are dropped.
//
// Speed: immutable uploads/thumbnails and week-cached CSS/JS are served from the
// colo cache (Cache API), as are the feed's resized images (/api/img).
// Searches and suggestions are the same for everyone who asks, so a colo keeps
// each answer briefly (EDGE_API): fresh for a minute, then served once more
// while a fresh copy is fetched behind it. Other HTML/JSON always revalidates.

async function keyedHash(secret, label, value) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(label + ":" + value));
  return Array.from(new Uint8Array(mac).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

function cellOf(ip) {
  if (ip.includes(".")) {
    const p = ip.split(".");
    if (p.length === 4) return p.slice(0, 3).join(".") + ".0/24";
  }
  if (ip.includes(":")) {
    // expand :: so the /48 is taken from real groups
    const [head, tail = ""] = ip.split("::");
    const h = head ? head.split(":") : [];
    const t = tail ? tail.split(":") : [];
    const groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
    return groups.slice(0, 3).join(":") + "::/48";
  }
  return ip;
}

// path → [seconds fresh, seconds it may be served stale while refreshing]
const EDGE_API = { "/api/search": [60, 300], "/api/suggest": [300, 1800] };

const STATIC_RE = /\.(png|jpe?g|webp|gif|apng|bmp|jfif|pjpeg|ico|svg|mp4|webm|mov|mkv|mp3|m4a|ogg|oga|opus|flac|wav|ttf|woff2|css|js|webmanifest)$/i;

export default {
  async fetch(request, env, ctx) {
    // Fail closed: without the secret salt the IP hashes would be guessable.
    if (!env.CELL_SALT) {
      return new Response("misconfigured", { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    const incoming = new URL(request.url);
    if (incoming.protocol === "http:") {
      incoming.protocol = "https:";
      return Response.redirect(incoming.toString(), 308);
    }
    // one canonical origin: passkeys and sessions are bound to openchan.app
    if (incoming.hostname !== "openchan.app" && !incoming.hostname.endsWith("workers.dev")) {
      incoming.hostname = "openchan.app";
      return Response.redirect(incoming.toString(), 301);
    }

    const read = request.method === "GET" || request.method === "HEAD";
    const api = read ? EDGE_API[incoming.pathname] : undefined;
    const cacheable = read && (STATIC_RE.test(incoming.pathname) || incoming.pathname === "/api/img" || !!api);
    const cache = caches.default;
    // bump to drop everything this Worker has cached so far
    const CACHE_VERSION = "2";
    const keyUrl = new URL(incoming.toString());
    keyUrl.searchParams.set("__cv", CACHE_VERSION);
    const cacheKey = new Request(keyUrl.toString(), { method: "GET" });
    let stale = null;
    if (cacheable) {
      const hit = await cache.match(cacheKey);
      if (hit && api) {
        const age = (Date.now() - Number(hit.headers.get("x-edge-stored") || 0)) / 1000;
        if (age < api[0]) return fromEdge(hit, request, "hit", age);
        if (age < api[1]) stale = hit;
      } else if (hit) {
        const r = new Response(request.method === "HEAD" ? null : hit.body, hit);
        r.headers.set("x-edge-cache", "hit");
        return r;
      }
    }

    // Fixed origin; path and query are set as components, so a path like
    // "//evil.com/x" can never be parsed as another host.
    const target = new URL("http://127.0.0.1:4173/");
    target.pathname = incoming.pathname;
    target.search = incoming.search;
    const headers = new Headers(request.headers);
    const ip = request.headers.get("cf-connecting-ip") || "";
    const country = request.headers.get("cf-ipcountry") || "";
    for (const h of [...headers.keys()]) {
      if (h.startsWith("cf-") || h.startsWith("x-client-")) headers.delete(h);
    }
    for (const h of ["x-forwarded-for", "x-real-ip", "true-client-ip", "forwarded", "cdn-loop", "x-country-code"]) {
      headers.delete(h);
    }
    headers.set("host", "127.0.0.1:4173");
    headers.set("x-forwarded-host", incoming.host);
    headers.set("x-forwarded-proto", "https");
    if (country === "T1") {
      headers.set("x-client-tor", "1");
      headers.set("x-real-ip", "fdff::7");
    } else if (ip) {
      headers.set("x-client-cell", await keyedHash(env.CELL_SALT, "cell", cellOf(ip)));
      const id = await keyedHash(env.CELL_SALT, "id", ip);
      headers.set("x-client-id", id);
      // Anubis binds its pass to X-Real-IP; give it a pseudonym, never the address
      headers.set("x-real-ip", "fd" + id.slice(0, 2) + ":" + id.slice(2, 30).match(/.{4}/g).join(":"));
    }

    const init = { method: request.method, headers, redirect: "manual" };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = request.body;
    }

    // a stale answer goes out at once; the fresh one is fetched and kept behind it
    if (stale) {
      ctx.waitUntil(
        env.ORIGIN.fetch(target.toString(), init)
          .then((r) => keepApi(cache, cacheKey, r, api))
          .catch(() => {}),
      );
      const age = (Date.now() - Number(stale.headers.get("x-edge-stored") || 0)) / 1000;
      return fromEdge(stale, request, "stale", age);
    }

    let upstream;
    try {
      upstream = await env.ORIGIN.fetch(target.toString(), init);
    } catch {
      return new Response("OpenChan is restarting. Try again in a moment.", {
        status: 502,
        headers: { "content-type": "text/plain; charset=utf-8", "retry-after": "5" },
      });
    }

    const out = new Response(upstream.body, upstream);
    out.headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
    out.headers.set("x-edge-cache", cacheable ? "miss" : "bypass");
    if (cacheable && request.method === "GET" && upstream.status === 200 && /public/.test(upstream.headers.get("cache-control") || "")) {
      ctx.waitUntil(api ? keepApi(cache, cacheKey, out.clone(), api) : cache.put(cacheKey, out.clone()));
    }
    return out;
  },
};

// Keep an API answer for its stale window. The origin's own cache-control (what
// browsers get) rides along and is restored when the copy is served.
async function keepApi(cache, key, res, [, staleFor]) {
  const cc = res.headers.get("cache-control") || "";
  if (res.status !== 200 || !/public/.test(cc) || !/json/.test(res.headers.get("content-type") || "")) return;
  const headers = new Headers(res.headers);
  headers.set("x-edge-origin-cc", cc);
  headers.set("x-edge-stored", String(Date.now()));
  headers.set("cache-control", `public, max-age=${staleFor}`);
  headers.delete("set-cookie");
  await cache.put(key, new Response(res.body, { status: 200, headers }));
}

function fromEdge(hit, request, state, age) {
  const r = new Response(request.method === "HEAD" ? null : hit.body, hit);
  r.headers.set("cache-control", hit.headers.get("x-edge-origin-cc") || "no-store");
  r.headers.delete("x-edge-origin-cc");
  r.headers.delete("x-edge-stored");
  r.headers.set("age", String(Math.max(0, Math.round(age))));
  r.headers.set("x-edge-cache", state);
  return r;
}
