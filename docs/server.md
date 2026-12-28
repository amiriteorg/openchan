<img src="../assets/icon.svg" width="48" height="48" alt="">

# The openchan search and image API

`server/` is the Node process behind `/api/*` on openchan.app: federated search across open image sources, a polite crawler and a web crawler that feed a local SQLite index, picture quality and content checks, and the image proxy. In production it runs as the standalone `openchan-api` process (`npm run api`, `server/main.ts`) behind openchan-gate; the app is [`web/`](../web/). See the [README](../README.md) and the runbook in [`deploy/README.md`](../deploy/README.md).

No tracking and no AI service: public APIs, a little crawling, local analysis.

---

## What it does

### Search — the raw open web, sorted
- **One search, many live sources** queried in parallel and interleaved so every source gets airtime, merged with the local index and the boards. Sources that are rate-limited or busy sit out; the rest still deliver, and index hits fill the gaps.
- **Two modes (18+ switch).** SFW by default; the app's 18+ switch asks for mature results from the sources that officially expose a rating — see “NSFW & safety” below.
- **Transparent provenance.** Every result carries source, creator, licence, dimensions and the original page link.
- **Slow sources.** A page goes out once most sources have answered. What each one said to a page is kept for three minutes (`server/answers.ts`): asked again, the page reuses those answers and the requests still under way, and what came too late for one page joins the next.
- **Caching.** Search responses are cached in the API (10 min) and, for a minute, at the Cloudflare edge (`deploy/cloudflare-worker/worker.js`).
- **Results say what was asked, where it counts** (`server/rerank.ts` `coverage`). A result must say enough of the search in its own words: a word in the title or tags counts fully, in the description 70%, in the place it was taken or the account that posted it a quarter. 50% is the bar (Admin → Rules → *How much of the search must match*): one word of two in the title, or a one-word search in the description; a place or account name alone never gets a picture in. For nature records (iNaturalist) the observer's notes and the place count only a quarter, since the picture shows the species, so "sunset beach" no longer brings every crab seen at a beach called Sunset Beach. The same weights order the page: title matches first.
- **Search syntax.** `kitchen -spider` leaves out anything that says spider (plurals too); `"art deco" poster` keeps the phrase together. Sources are asked the plain words.
- **From.** The filter row's *From* asks one group of sources only (museums and archives, photos, art and illustration, social and boards, nature, GIFs and clips; `src/lib/sourceGroups.ts`) and reads only their pictures from the index.
- **A slim index for searching** (`items_cover`): every column a search filters and orders by, so a search picks its page without reading thousands of 4 KB records, then reads just that page's. A new or small index gets it at startup; an existing big one needs it built once by hand while the API runs (`CREATE INDEX IF NOT EXISTS items_cover ON items(rid, mature, dupe, ai, qscore, tier, w, h, indexed_at, source)`, from any SQLite shell); crawl writes wait and are dropped meanwhile.
- **A page never waits long for the index.** The index's half of a page starts alongside the live sources; the quick first paint waits at most 0.7 s for it and the full page about 2.5 s (`INDEX_DEADLINE_MS`). A cold search (its pages not in memory) can take several seconds on production's storage, where an uncached read costs about 2 ms; it keeps going and is ready for the next ask. Reader threads keep their own 768 MB page cache (`OPENCHAN_READER_CACHE_MB`), and the quality probe's slow reads run on a thread of their own.
- **Very common words stay fast.** A search that matches more than 40,000 pictures ("portrait") would make the text index score every match before picking the best; those take the newest few thousand pictures that say it in their title and rank those by quality instead (milliseconds, at any index size). Pictures that say only part of a search are found the same way: by the rarer of two words, or by pairs of three or more. Ranking them all took 4–13 s at 15 million pictures.
- **How pictures look** (`server/look.ts`). A small open vision model (CLIP ViT-B/32, 8-bit, on the CPU, about 10–20 ms a picture, on a thread of its own) scores a picture's appeal and spots what isn't really one: pages of text, charts, logos, screenshots, blank tiles. For you shows the better-looking ones first, comparing each source with itself so none is pushed out, keeps those non-pictures out, never puts two of the same thing together, and leaves one pick in eight to chance. In a search it only settles ties. Nothing leaves the machine. Optional: it needs `onnxruntime-node` and the model at `data/models/clip-vit-b32-vision-q8.onnx` ([source](https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model_quantized.onnx), sha256 `583fd111…9839299`); without them everything works as before.

### The index — a polite crawler you control
- **Local, persistent index** of normalized image metadata in `data/index.db` (SQLite; no re-hosting, just titles, tags, links, dimensions, palettes where the source provides them). Admins see it under Admin.
- **Every search feeds the index automatically** — page one of every live search is indexed in the background, so repeated or similar searches get faster and survive source outages (index hits are merged with live results and counted as “from local index”).
- **Size.** The main index keeps up to 15 million pictures and the separate 18+ index up to 5 million (Admin → Rules → Limits; about 3.8 KB a picture on disk). Past a limit pictures make room: from the oldest stretch, copies and poor ones first. The main crawl goes on at a full index, at a quarter of its pace, so the index keeps renewing. Every crawl pauses by itself when free disk space drops below *Keep free on disk*.
- **Bulk crawl lanes** (`server/bulk.ts`): one per keyword source, walking a vocabulary of a few thousand terms that grows from the index's own most common tags (1,500 new terms every ten minutes while any lane has run dry). The main crawl also reads whole collections people chose: Wikimedia Commons' 23,000 featured pictures and 480,000 quality images, and the National Gallery of Art's 64,000 open-access works (`npm run import:nga` makes the file it reads). The 18+ crawl adds **walks** (`server/walks.ts`): Danbooru, e621, yande.re, Konachan and Xbooru read newest to oldest by post id, 100–320 posts a request, one request every 4 s per walk (about 300,000 pictures an hour in all; twice that crowded the disk and slowed searches), with no vocabulary to run out of; a walk keeps its place across restarts and, once at the end, re-reads the newest posts every six hours. Every page is checked for minors (the boards' own tags, underscores read as spaces: "young", "cub", "foal", "aged down"…) before anything is kept. Derpibooru and Furbooru (one operator) shut out an address that asks often, so they get a keyword lane at one request every 15 s and no walk. The background re-check of stored pictures (`server/contentSweep.ts`) runs on the index's writer thread, the 18+ index first, and picks up where a restart left it.
- **Crawl plan.** Pick any of the **30 channels** grouped by category (or select all/none per category), add your own custom queries, choose 1–5 pages per query, and optionally include mature-rated sources (only when 18+ mode is on). The console shows total jobs, live progress, found / new / skipped counts, the current job, and a timestamped crawl log.
- **How the channel crawler works.** One job = one query × one page through every enabled source via its public API, round-robin merged, deduplicated by id/URL, then a ~0.65s pause before the next job. Responses are cached, cooldowns are respected, and every job is abortable. Progress is saved after every job and flushed on exit.
- **Web crawler.** A second crawler (Admin) walks any http(s) site you point it at — imageboards, boorus, forums, galleries, design feeds, photo archives, blogs, or a direct image URL. It extracts images from `img` (including `srcset`, lazy-load `data-*` attributes on any element), `<source>`, `<video poster>`, `og:image` / Twitter / `itemprop` meta, JSON-LD `image` fields, CSS backgrounds and `<style>`, links to image files, forum attachment URLs and inline JSON URLs. It follows **threads, gallery detail pages and pagination priority-first** (pagination stays at the same depth so threads/galleries can be paged through fully), round-robins across seed sites so every seed gets a fair share, respects `robots.txt` (Allow/Disallow, `Crawl-delay`) by default, and is bounded by 96 seeds, max pages (1–5,000), max depth (0–8 hops), max images (1–20,000), 1–8 parallel lanes, and a same-site toggle.
- **Smart crawling tags.** Each crawled image gets normalized tags built from its site and content type (chanboard / imageboard / booru / forum / gallery / adult site), filename, alt text, page title and URL path — skipping hashes, timestamps, dimensions and boilerplate — so the index tag cloud and search are useful out of the box. Generic `File: 1234.jpg` alts and timestamp filenames fall back to the page title or host, and declared images smaller than 64 px are skipped.
- **Seed packs.** Preset seed lists by category (imageboards, boorus, design & inspiration, social feeds, photos & stock, museums & archives, news, film & music, and 18+ presets whose results are tagged mature). Packs combine and every seed line stays editable. On openchan.app the web crawler and its packs are admin-only (the gate refuses non-GET `/api/*` calls from other accounts).
- **Arbitrary-host images.** Web-crawl images are relayed through `/api/img` with `any=1` (plus `ref=<page>` as the Referer), allowing any http(s) host while keeping the same-origin canvas-safe cache.
- **18+ auto-tagging.** Seeds, pages, image paths, filenames and alt text are checked against an adult-host/TLD/keyword list (`src/lib/webCrawl.ts`) — including adult forums, galleries, boorus and 4chan’s adult boards — so each adult seed’s results are flagged mature automatically while SFW seeds in the same crawl stay SFW; a "tag every image 18+" toggle forces it for the whole run. Mature entries stay hidden in search, index browse and web crawl until 18+ mode is on.

### NSFW & safety — what “raw & uncensored” means here
OpenChan is **SFW by default**. The 18+ switch asks the sources that officially expose a rating to include mature results and reveals mature items found by the web crawler; everything else is unchanged:
- **Openverse** — `mature=true` (adult CC-licensed web images from its index);
- **Wallhaven** — purity `111` (SFW + sketchy + NSFW), only when `WALLHAVEN_API_KEY` is configured;
- **GIPHY** — rating `r` instead of `pg-13`, when `GIPHY_API_KEY` is configured;
- **TMDB** — adult titles included, when `TMDB_API_KEY` is configured;
- **Web crawl** — seeds from adult hosts or adult-looking URLs/files are auto-tagged 18+ and surfaced once 18+ mode is on.
- **One verdict everywhere** — `src/lib/contentTags.ts` judges each picture (18+, forbidden near minors, graphic warning) in the source runner, on every index write, at serving time and in a background re-check of both indexes (`server/contentSweep.ts`, once per `CONTENT_RULES_VERSION` and after a content rule changes). Ambiguous words only count with company, harmless look-alikes (“Harris Brisbane Dick Fund”, Swedish “sex” = six, “hanging scroll”, “Al Gore”) are taken out first, and paintings or diagrams need twice the evidence for a graphic label. Museum and archive pictures lose an 18+ mark that only our words gave them; a source’s own rating is never undone.

Everything else (Wikimedia, Europeana, museums, NASA, Open Library, TVMaze, Deezer, Podcasts, Pexels, Unsplash, Pixabay, Flickr feed) stays as the source serves it. The channel crawler never bypasses source filters or licence terms, and the web crawler respects `robots.txt` by default and never logs in or bypasses paywalls. Mature items are flagged and badged; the index never returns mature entries unless 18+ mode is on; turning the switch off restores SFW-only immediately. “Raw” here means straight from the open archive — unshaped by a recommendation feed, always credited and linked — plus whatever you deliberately crawl.

### GIFs and videos — streamed, never stored
- **GIFs** (animated GIFs and silent loops) show for everyone: a still frame in the grid that starts moving while the tile is on screen (a few at a time; never with Save-Data or reduced motion), and the loop itself in the viewer.
- **Videos** show only when the viewer turns on *Videos* in the menu (`video=1` on `/api/search`); with it off, video-only sources aren't asked at all.
- **`/api/stream`** (`server/stream.ts`) relays the source's bytes as they arrive: nothing is written to disk, the edge Worker doesn't cache it, and the source never sees the visitor. Range requests pass through (seeking, partial loads). HLS playlists are rewritten so every variant, segment and key comes through the relay too (Safari plays HLS natively; other browsers load `hls.js` on demand).
- **Several copies per clip** (`streamAlts`, each signed): other sizes and formats — PeerTube's HLS playlist then its MP4s, Commons' VP9 WebMs then its MPEG-4 .mov, NASA's and the Internet Archive's other files. The player opens the first copy the browser can play, moves to the next when one fails or stalls, retries a copy that broke mid-clip, and lists the sizes in its quality menu. PeerTube copies are checked at search time (two bytes, asked the way the relay asks), so clips an instance no longer serves don't show.
- **The relay steadies the source:** one retry on a dropped connection, 502/503/504 or a brief 429; playlists are always fetched whole (Safari asks for two bytes first); WebVTT subtitles inside playlists pass through.
- **The player** (`web/src/player.tsx`, loaded with the first video) has its own controls: a scrubber with buffered progress, sound (remembered), speed, quality (HLS levels or the clip's copies), loop, captions, picture in picture, full screen, double-tap to skip 10 s, lock-screen controls, and keys — space/K, J/L, Shift+←/→, ↑/↓, M, F, C, 0–9, < and >. ← and → still move between pictures.
- **Only what openchan found plays:** each stream address in a search result carries an HMAC (`streamSig`, key in `data/stream.key`), so the relay isn't an open proxy.
- **Formats browsers can't play** (MKV, AVI, FLV, WMV, MPEG…) are converted to fragmented MP4 while they stream (`remux=1`), when ffmpeg is installed (`OPENCHAN_FFMPEG`, `/work/opt/ffmpeg/ffmpeg`, or `ffmpeg` on the path). That costs about a core each; Admin → Rules → *Videos converted at once* caps it (and *Videos playing at once* caps streams, 16 per network).

### Private by design
- Remote images are relayed through the same-origin `/api/img` proxy: a host allowlist for normal search sources, and `any=1` + `ref` (Referer) for hosts found by the web crawler, so upstream hosts never see the user’s IP or cookies and the browser can draw them to canvas.

---

## Sources

| Source | What it adds | Mature-capable | Notes |
| --- | --- | --- | --- |
| **Openverse** | CC photos, art, media from the open web | Yes (18+ mode) | Anonymous search quota is small (10/day); OAuth env vars raise it. |
| **Wikimedia Commons** | Photos, archival scans, diagrams | — | CirrusSearch occasionally answers “too busy”; retried once, then reported. |
| **Europeana** | Open-licence European museum & archive images | — | Uses the shared `api2demo` key by default (set `EUROPEANA_API_KEY` for your own); previews are 400 px. |
| **Wallhaven** | Digital art, illustration, wallpapers | Yes (needs `WALLHAVEN_API_KEY` for purity 111) | SFW by default. |
| **Flickr Live** | Fresh public uploads from the Flickr feed | — | Latest uploads per tag, no pagination. |
| **Cleveland Museum of Art** | CC0 artworks, prints, objects | — | Open Access API. |
| **The Met** | Open-access art and artifacts | — | Search + object lookups; rare temporary 403s are skipped. |
| **NASA** | Space, Earth science, mission imagery | — | Public domain. |
| **Open Library** | Vintage & modern book covers | — | Cover art requires checking the original source. |
| **TVMaze** | TV series posters & key art | — | Great for crime, drama and cult-TV searches. |
| **Deezer** | Album covers / record sleeves | — | 1000 px artwork. |
| **Podcast Art (Apple)** | Podcast cover art | — | 600 px artwork. |
| **National Gallery of Art** | Paintings, prints, drawings, photographs, CC0 | — | From its open data files, into the index. |
| **Scryfall** | Fantasy illustration (Magic card art), credited to the artist | — | At most 10 requests a second. |
| **DeviantArt** | Art of every kind | Yes | Public RSS feeds. |
| **David Rumsey Maps** | Historical maps and atlases | — | Slow search: crawl only. |
| **Pexels** *(optional)* | Stock photography | — | Enable with `PEXELS_API_KEY`. |
| **Unsplash** *(optional)* | Community photography | — | Enable with `UNSPLASH_ACCESS_KEY`. |
| **Pixabay** *(optional)* | Free photos & illustrations | — | Enable with `PIXABAY_API_KEY`. |
| **GIPHY** *(optional)* | GIFs & stickers | Yes (rating `r`) | Enable with `GIPHY_API_KEY`. |
| **TMDB** *(optional)* | Movie posters & backdrops | Yes (adult titles) | Enable with `TMDB_API_KEY`. |

Optional env keys: `ARENA_TOKEN` (Are.na personal token: 120 reads a minute for the channel crawl), `OPENVERSE_CLIENT_ID` + `OPENVERSE_CLIENT_SECRET` (50 results a page instead of 20), `WALLHAVEN_API_KEY`, `EUROPEANA_API_KEY`, `PEXELS_API_KEY`, `UNSPLASH_ACCESS_KEY`, `PIXABAY_API_KEY`, `GIPHY_API_KEY`, `TMDB_API_KEY`. Admin shows which are configured. On the server they live in `$DATA/sources.env`, which `deploy/jschan/start.sh` exports to the API only.

---

## Run it

```bash
npm install
npm run api        # node --experimental-strip-types server/main.ts → 127.0.0.1:4174 (OPENCHAN_API_PORT)
npm run dev:web    # the app on http://localhost:5174, /api proxied (see web/vite.config.ts)
npm run typecheck
npm test
```

Node ≥ 22.15 (type stripping + `module.registerHooks`). The index is stored in `data/index.db` (SQLite, gitignored; `OPENCHAN_DATA_DIR` moves it).

---

## Project map

```
server/
  main.ts        Standalone HTTP server for /api/* (graceful SIGTERM drain)
  api.ts         Routes: /api/search, /api/suggest, /api/img, /api/sources, /api/health, /api/index/*, /api/web/*, /api/admin/*
  sources.ts     Source adapters, retry/cooldown, interleaving, maturity flags
  relevance.ts / rerank.ts  On-topic filtering and ordering for design categories
  suggest.ts     Search suggestions
  indexStore.ts  Persistent local index (SQLite, data/index.db), scoring search, stats, auto-prune
  indexReader.ts Read-only connections on worker threads: searches never block the event loop
                 (the WAL checkpoint runs on a thread of its own too; /api/health reports loopLagMs)
  indexWriter.ts The index's writer thread: crawl results and quality checks are tagged, judged and
                 written there, in short transactions, never on the API's thread
  crawler.ts     Polite job queue over channels/queries, live progress + log
  bulk.ts / bulkVocab.ts / arena.ts  Background crawl lanes and their vocabulary
  webCrawler.ts  Site crawler: robots.txt, image/link extraction, adult auto-tagging
  quality.ts     Picture quality checks (size, sharpness, dHash duplicates, dominant colour)
  contentSweep.ts Background re-check of both indexes when content rules change
  stream.ts      Video/GIF relay: signed addresses, Range pass-through, HLS rewrite, ffmpeg conversion
  proxy.ts       Image relay (allowlist + any-host mode with Referer), memory + disk cache, resizing
  rules.ts / adminSettings.ts / admin.ts  Admin → Rules, settings, takedowns
  canvasApi.ts / canvasStore.ts  Canvases
  publicStore.ts Public boards feed
  util.ts        HTML cleaning, tag normalization, fetch helpers
src/             Code shared by the server and web/
  types.ts       WebImage and friends
  lib/
    categories.ts Topic taxonomy + text classifier
    channels.ts   Categories + crawl/index channels
    contentTags.ts / warnings.ts / minors.ts  The 18+, graphic and minors verdicts
    webCrawl.ts   Adult-host/keyword detection + web crawler presets
    ai.ts         AI-generated picture detection from metadata
    dedupe.ts     Canonical identity for pictures
    gridImage.ts  The /api/img variants the app requests (and the server pre-caches)
    orderKey.ts   Excalidraw fractional-index repair for canvases
```

---

## Deployment (Cloudflare Tunnel)

openchan runs behind a Cloudflare Worker (`deploy/cloudflare-worker/`) that owns the custom domains and reaches the origin through a Cloudflare Tunnel (Workers VPC binding), so the origin has no public inbound ports. On the origin: Anubis (:4173) → openchan-gate (:4180, Rust) → the web app, the Node search/image API (:4174) and jschan (:7000) with MongoDB and Redis. `deploy/jschan/install-userland.sh`, `setup.sh` and `start.sh` bring it up without root; `deploy/netcup.md` covers a systemd host. See [`deploy/README.md`](../deploy/README.md) for the architecture, privacy model, paths and update commands.

---

## Notes & limits

- **Source reality.** These are public APIs with varying rate limits and uptime. Openverse’s anonymous search quota is small (10/day — cached, and index hits cover gaps); Europeana’s demo key is shared; Wikimedia’s search backend occasionally returns “too busy”; The Met now and then 403s single object lookups. The server retries once, cools down on 429s, caches results for 10 minutes, and reports which sources sat out on each search and in the crawl log. Optional keyed sources stay hidden until their env vars are set.
- **The index is metadata, not a mirror.** It stores titles, tags, creators, licences, links, dimensions and palettes from the sources. Images are always loaded from (or proxied from) their origin, credited and linked. The channel crawler talks to the public APIs listed above; the web crawler fetches only the http(s) pages and image URLs you give it or that it follows from those seeds, and always respects `robots.txt` unless you turn that off.
- **Web crawl limits & speed.** Up to 96 seeds and 8 parallel crawl lanes (default 4) across hosts, with a polite 120 ms gap per host or the site’s `Crawl-delay`. Round-robin scheduling across seed sites, up to 5,000 pages, depth 8, 20,000 images per run; HTML capped at 5 MB per page, 15 s request timeout, tiny images (<64 px) and chrome/SVG icons skipped, up to 1,200 images per page, 500 links scanned and 120 priority links queued per page. Follows threads, attachments, pagination, `rel=next` and meta refresh; sparse seed sites also mine `robots.txt` sitemaps and `/sitemap.xml` (including sitemap indexes). Extracts `srcset`, lazy `data-*` sources, Open Graph/Twitter images, JSON-LD, CSS backgrounds, `<video poster>` and escaped URLs. Tracking query params are ignored when deduping. Login/register/cart/feed boilerplate is skipped. Always check a site’s terms before reusing crawled images — everything discovered is labelled “Source site — check terms”.
- **Image proxy cache.** `/api/img` keeps a three-tier cache: an in-memory LRU (768 MB of resized variants + 160 MB of raw upstream bytes), a persistent on-disk cache in `data/image-cache` (6 GB by default, set in Admin → Rules → Image cache size; least recently used out first), and browser HTTP caching (`immutable`, 1 year, strong ETag with 304 support, plus `X-Cache: memory|disk|miss` headers and `Access-Control-Allow-Origin`). Concurrent requests for the same image share one upstream fetch. Resizes take turns (`server/turns.ts`): what a visitor is waiting for, then prefetches, then background checks, so a cached picture never waits behind the crawler.
- **Licences vary.** Every image displays its source licence and links to the source page. Some sources (Openverse, Flickr, Wallhaven, Open Library covers, album/podcast/TV/film artwork, non-public-domain Met works) require you to check the original terms before reuse; CC0 / Public Domain items from Cleveland, NASA, the Met and CC-licensed Openverse works are labelled explicitly.
- **Storage limits.** Each index is capped at 3,000,000 entries by default (Admin → Rules → Most pictures per index) and prunes the oldest a few hundred at a time; crawls pause when free disk drops below Admin → Rules → Keep free on disk. Deleting `data/index.db*` while the server is stopped clears the index.

## For you, apps, pens, MCP

- **For you** (`server/foryou.ts`, `server/foryouApi.ts`, `web/src/taste.ts`): `POST /api/foryou`. Signals live in the visitor's browser and are sent with each request; the server stores none. Seeds are grouped into up to eight interests, none may fill more than 25% of a page, and every setting keeps a share from outside them. Candidates come from memory: a rolling pool (30,000, `OPENCHAN_POOL`) sampled from the index and the topic pages, never from visitors' searches. A picture is shown once its tile is cached. Saved to `data/foryou.ndjson.gz` every 20 minutes and on shutdown.
- **Apps** (`server/apps.ts`): `GET /api/apps`, `/api/apps/:id`. App Store charts of six countries, Mac App Store, Flathub and WordPress themes in `data/apps.db`, refreshed weekly; a search with few hits asks Apple's search. Apple allows about 20 calls a minute, so everything goes through one queue. `OPENCHAN_APPS=0` turns the crawl off.
- **Pens** (`server/pens.ts`, `web/src/pens.tsx`): code is only ever served as JSON and run inside `/api/pen/frame`, which has an opaque origin and no network. The gate sends the same policy (a test compares them).
- **MCP** (`server/mcp.ts`): `POST /mcp`, stateless Streamable HTTP, no sign-in, nine tools, limits per network. It can't post to boards. Anubis lets AI clients through on this path only.
- **Reverse image search**: `/api/search?q=match:<16 hex digits>`, a difference hash made in the browser (`web/src/match.ts`).
- **Search order**: `sort=new|large`.
- **Uploads that aren't media** are served as sandboxed plain-text downloads whatever their name (`RE_UPLOAD` in `gate/src/main.rs`).
