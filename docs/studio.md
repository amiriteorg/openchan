<img src="../assets/icon.svg" width="48" height="48" alt="">

# The openchan studio

> This is the original visual-research studio. Its server code (`server/`) still powers the search and image API — in production as the standalone `openchan-api` process (`npm run api`, `server/main.ts`) — but the main app is now [`web/`](../web/). See the [README](../README.md).

> **Production (since 2026-12-18): one app on jschan + a Rust gate.** https://openchan.app / https://ochan.app
> serve [`web/`](../web/) — a lean Feed · Boards · Saved app (open-web image search merged with images
> posted to the boards, catalog/thread views with inline posting) — in front of
> [jschan](https://gitgud.io/fatchan/jschan) 1.7.3, all behind **openchan-gate** ([`gate/`](../gate/), Rust/axum):
> static serving, upload hash gate, pseudonymous IPs, no access log. jschan's classic pages are restyled
> to match ([`deploy/jschan/overlay/`](../deploy/jschan/overlay/)). Runbook: [`deploy/README.md`](../deploy/README.md).
>
> The studio UI documented below (moodboard editors, crawl consoles) is no longer the main UI; it is served
> at `/feed/` only when the origin runs it instead of the standalone API (`OPENCHAN_STUDIO=1` in `start.sh`).


**The visual internet, sorted — then indexed.** A visual research studio: federated search across a dozen open image archives and feeds (plus five more when you add keys), a polite local crawler that indexes all of it, a general web crawler that walks any site you point it at for images, automatic colour + mood tagging that runs in your browser, and three ways to arrange what you find — moodboard canvas, storyboard, and imageboard. Light, image-first interface inspired by Cosmos and Pinterest.

Built with React 19, TypeScript, Tailwind CSS 4 and Vite. Accounts are optional (on openchan.app they only sync Saved); no tracking, no AI service — just public APIs, a little crawling, local analysis and a canvas.

---

## What's inside

### Discover — the raw open web, sorted
- **One search, twelve live sources.** Openverse, Wikimedia Commons, Europeana, Wallhaven, Flickr Live, Cleveland Museum of Art (CC0), The Met, NASA, Open Library book covers, TVMaze (TV posters), Deezer (album covers) and Apple Podcasts cover art are queried in parallel and interleaved so every source gets airtime. Five more sources unlock with API keys (see below).
- **30 mood packs in six categories** — Design, Dark, Fun, Crime, Raw & real, and Nature. Each pack is a live search, not a static gallery: Concrete & glass, Swiss pulse, Bauhaus geometry, Type specimens, Floating world, After hours, Gothic, Occult, Abandoned, Midnight horror, Acid graphics, Pop!, Arcade, Big top, Kitsch, Film noir, True crime, Heist, Detective, Wanted, Street, Raw & real, Protest, Roadside, Vernacular, Botanical plates, Deep field, Deep sea, Fungi, Anatomy.
- **Two search modes (18+ gate).** SFW by default. An explicit age-checked **18+ unfiltered** switch in the sidebar unlocks mature-rated results from the sources that officially expose a content rating — see “NSFW & safety” below.
- **Transparent provenance.** Every card and the detail lightbox show source, creator, licence (with link), dimensions, original page link, and a credit line. Mature items carry an `18+` badge. Indexed items are marked when served from the local index.
- **Live, on-device tagging.** As each thumbnail loads, a small palette engine (deterministic k-means over a 40×40 sample) extracts dominant colours, a colour family, hue, lightness, saturation and contrast. From that it derives tags like `pastel`, `moody`, `airy`, `vibrant`, `electric`, `monochrome`, `noir`, `muted`, `high contrast`, `warm`, `cool`, `earthy`; saved images also gain structural/quality tags (`tall`, `wide`, `square`, dominant colour, `high-res`, `low-res`).
- **Filter and sort like a colourist.** Filter by source, shape (landscape / portrait / square), colour family (nine swatches) and minimum size (long edge ≥ 800 / 1200 / 1920 / 2560 px); sort by relevance, largest first, colour sweep, light→dark, or “Surprise me”. The active-filter counter and one-click clear sit next to a **Fit: Crop / Whole** toggle that switches every grid card between edge-to-edge cropping and showing the whole image.
- **Detail lightbox.** Keyboard-browsable (← → Esc), large image, palette swatches (click to copy hex), auto tags, source tags, add-your-own tags, add to board, save to vault, copy image URL, open source — plus a resolution badge (Web / HD / Full HD / 2K+ / 4K with megapixels) when dimensions are known.
- **Load more** pulls the next page from sources that support pagination. Search responses are cached server-side (10 min) and client-side (10 min), keyed by SFW/18+ mode.
- **Graceful degradation.** If a source is rate-limited or busy, the rest still deliver; the UI says which ones sat out, and local-index hits fill the gaps.
- **Image fit & hover polish.** Tall/wide aspect ratios are preserved in the masonry (0.5–2.4 clamp) so 9:16 pins and panoramas are not chopped; card hover metadata sits on a dark scrim in white text for readable contrast. Grid cards default to Crop, and the Whole toggle remembers your choice in workspace settings.

### The Index — a polite crawler you control
- **Local, persistent index** of normalized image metadata in `data/index.db` (SQLite; no re-hosting, just titles, tags, links, dimensions, palettes where the source provides them). Browse it at **Index** in the sidebar.
- **Every search feeds the index automatically** — page one of every live search is indexed in the background, so repeated or similar searches get faster and survive source outages (index hits are merged with live results and counted as “from local index”).
- **Crawl plan.** Pick any of the **30 channels** grouped by category (or select all/none per category), add your own custom queries, choose 1–5 pages per query, and optionally include mature-rated sources (only when 18+ mode is on). The console shows total jobs, live progress, found / new / skipped counts, the current job, and a timestamped crawl log.
- **How the channel crawler works.** One job = one query × one page through every enabled source via its public API, round-robin merged, deduplicated by id/URL, then a ~0.65s pause before the next job. Responses are cached, cooldowns are respected, and every job is abortable. Progress is saved after every job and flushed on exit.
- **Web crawler.** A second crawler on the Index page walks any http(s) site you point it at — imageboards, boorus, forums, galleries, design feeds, photo archives, blogs, or a direct image URL. It extracts images from `img` (including `srcset`, lazy-load `data-*` attributes on any element), `<source>`, `<video poster>`, `og:image` / Twitter / `itemprop` meta, JSON-LD `image` fields, CSS backgrounds and `<style>`, links to image files, forum attachment URLs and inline JSON URLs. It follows **threads, gallery detail pages and pagination priority-first** (pagination stays at the same depth so threads/galleries can be paged through fully), round-robins across seed sites so every seed gets a fair share, respects `robots.txt` (Allow/Disallow, `Crawl-delay`) by default, and is bounded by 96 seeds, max pages (1–5,000), max depth (0–8 hops), max images (1–20,000), 1–8 parallel lanes, and a same-site toggle.
- **Smart crawling tags.** Each crawled image gets normalized tags built from its site and content type (chanboard / imageboard / booru / forum / gallery / adult site), filename, alt text, page title and URL path — skipping hashes, timestamps, dimensions and boilerplate — so the index tag cloud and search are useful out of the box. Generic `File: 1234.jpg` alts and timestamp filenames fall back to the page title or host, and declared images smaller than 64 px are skipped.
- **Seed packs.** Preset seed lists by category (imageboards, boorus, design & inspiration, social feeds, photos & stock, museums & archives, news, film & music, and 18+ presets whose results are tagged mature). Packs combine and every seed line stays editable. On openchan.app the web crawler and its packs are admin-only (the gate refuses non-GET `/api/*` calls from other accounts).
- **Arbitrary-host images.** Web-crawl images are relayed through `/api/img` with `any=1` (plus `ref=<page>` as the Referer), allowing any http(s) host while keeping the same-origin canvas-safe cache.
- **18+ auto-tagging.** Seeds, pages, image paths, filenames and alt text are checked against an adult-host/TLD/keyword list (`src/lib/webCrawl.ts`) — including adult forums, galleries, boorus and 4chan’s adult boards — so each adult seed’s results are flagged mature automatically while SFW seeds in the same crawl stay SFW; a "tag every image 18+" toggle forces it for the whole run. Mature entries stay hidden in search, index browse and web crawl until 18+ mode is on.
- **Stats & browse.** Images indexed, channels crawled, source distribution bars (click to filter), queries in memory, mature item count, disk size, top tags. The browse panel searches titles, tags, creators and crawl queries; filters by source, tag, shape and minimum size; sorts by relevance, newest or largest; offers the same Crop/Whole fit toggle; shows 48 at a time with “Show more”, and opens straight into the lightbox / boards. Clear the index any time (when idle).
- **Optional keys panel** shows which environment variables are configured.

### NSFW & safety — what “raw & uncensored” means here
OpenChan is **SFW by default**. The 18+ switch asks the sources that officially expose a rating to include mature results and reveals mature items found by the web crawler; everything else is unchanged:
- **Openverse** — `mature=true` (adult CC-licensed web images from its index);
- **Wallhaven** — purity `111` (SFW + sketchy + NSFW), only when `WALLHAVEN_API_KEY` is configured;
- **GIPHY** — rating `r` instead of `pg-13`, when `GIPHY_API_KEY` is configured;
- **TMDB** — adult titles included, when `TMDB_API_KEY` is configured;
- **Web crawl** — seeds from adult hosts or adult-looking URLs/files are auto-tagged 18+ and surfaced once 18+ mode is on.
- **One verdict everywhere** — `src/lib/contentTags.ts` judges each picture (18+, forbidden near minors, graphic warning) in the source runner, on every index write, at serving time and in a background re-check of both indexes (`server/contentSweep.ts`, once per `CONTENT_RULES_VERSION` and after a content rule changes). Ambiguous words only count with company, harmless look-alikes (“Harris Brisbane Dick Fund”, Swedish “sex” = six, “hanging scroll”, “Al Gore”) are taken out first, and paintings or diagrams need twice the evidence for a graphic label. Museum and archive pictures lose an 18+ mark that only our words gave them; a source’s own rating is never undone.

Everything else (Wikimedia, Europeana, museums, NASA, Open Library, TVMaze, Deezer, Podcasts, Pexels, Unsplash, Pixabay, Flickr feed) stays as the source serves it. The channel crawler never bypasses source filters or licence terms, and the web crawler respects `robots.txt` by default and never logs in or bypasses paywalls. Mature items are flagged and badged; the index never returns mature entries unless 18+ mode is on; turning the switch off restores SFW-only immediately. “Raw” here means straight from the open archive — unshaped by a recommendation feed, always credited and linked — plus whatever you deliberately crawl.

### Moodboard canvas — freeform thinking
- Infinite pan/zoom canvas with dot, grid, blueprint, paper, graph and sand backgrounds.
- **Tools:** Select (V, with shift-drag marquee, multi-select, alignment guides & snapping), Hand/pan (H, Space+drag, middle-mouse, trackpad scroll, ⌘/Ctrl+scroll or pinch to zoom), Sticky note (N), Text (T), Colour swatch (S), Section frame (F), Connector arrows (C), Add from vault, Upload.
- **Elements:** images (cover/contain, corner radius, captions, rotation), sticky notes in eight papers with handwriting type, display text in serif/sans/mono with size, weight, alignment and colour, palette swatches (row/stack/grid, hex labels), labelled section frames, and curved arrow/line/dashed connectors with editable labels and colours.
- **Editing:** drag to move with snap-to-edge guides, eight-handle resize (images keep aspect unless Shift), double-click inline edit for notes and text, inline add-tag, duplicate, copy/paste, arrow-key nudge, layer ordering (`[` `]` + inspector), 60-step undo/redo, **Tidy into a grid**, align/distribute, and “Place swatches on canvas” from any image or selection.
- **Inputs:** drop image files anywhere on the canvas, paste images or text from the clipboard, or pick from your vault. Large uploads are downscaled automatically and stored in IndexedDB.
- **Export PNG** renders the whole board — background pattern, frames, images, captions, notes, text, swatches and connectors — to a crisp PNG (up to ~4096 px) with no server round-trip.

### Storyboard — sequence and pitch
- Numbered shot cards in a responsive two-column strip: 16:9, 2.39:1, 3:2, 4:3, 1:1 or 9:16 frames.
- Per-shot fields: title, action/description, camera/movement, duration (seconds). Swap a frame, duplicate, delete, move earlier/later, or drag the grip to reorder. Add frames from your vault or upload them; a lone empty opening shot is automatically filled by the first image.
- **Present mode:** full-screen cinema player with letterboxed frame, shot counter, title/action/camera meta, auto-advance based on each shot’s duration, progress bar and keyboard control (← → Space Esc).
- **Export sheet:** a print-style PNG with the board title, logline, frame count, runtime and every shot’s frame, number, title, action, camera note and duration.

### Imageboard — the reference wall
- Tagged grid wall with 2–5 columns, manual drag-reorder, and view sorting by recently saved, title, colour sweep or source.
- One-click filtering by any tag derived from the board’s images (source tags + auto mood tags + your custom tags).
- Per-card inspect, remove, palette strip; add images from the vault or upload; **Export sheet** produces an editorial contact-sheet PNG with titles, credits, palettes and top tags.

### Vault — saved & tagged
- Every image you bookmark or place on a board lands here with its palette, automatic tags and your custom tags.
- Search, tag-chip filtering (with counts), sort by newest / oldest / title / colour, upload your own, open in the lightbox, add to board, remove. Removing an image also removes it from boards (noted in the toast).

### Local-first & private
- Boards, vault metadata, custom tags, recent searches and preferences (including the 18+ flag) live in `localStorage`; uploaded image bytes live in IndexedDB; the index lives in `data/index.db` (SQLite). Nothing is sent anywhere except search/crawl queries and image proxy requests to the local server.
- Remote images are relayed through a same-origin `/api/img` proxy: a host allowlist for normal search sources, and `any=1` + `ref` (Referer) for arbitrary hosts discovered by the web crawler — so the browser can draw them to canvas for palette extraction and PNG export without tainting, and upstream hosts never see the user’s IP or cookies.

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
| **Pexels** *(optional)* | Stock photography | — | Enable with `PEXELS_API_KEY`. |
| **Unsplash** *(optional)* | Community photography | — | Enable with `UNSPLASH_ACCESS_KEY`. |
| **Pixabay** *(optional)* | Free photos & illustrations | — | Enable with `PIXABAY_API_KEY`. |
| **GIPHY** *(optional)* | GIFs & stickers | Yes (rating `r`) | Enable with `GIPHY_API_KEY`. |
| **TMDB** *(optional)* | Movie posters & backdrops | Yes (adult titles) | Enable with `TMDB_API_KEY`. |

Optional env keys: `ARENA_TOKEN` (Are.na personal token: 120 reads a minute for the channel crawl), `OPENVERSE_CLIENT_ID` + `OPENVERSE_CLIENT_SECRET` (50 results a page instead of 20), `WALLHAVEN_API_KEY`, `EUROPEANA_API_KEY`, `PEXELS_API_KEY`, `UNSPLASH_ACCESS_KEY`, `PIXABAY_API_KEY`, `GIPHY_API_KEY`, `TMDB_API_KEY`. The Index page and the Sources dialog show which are configured. On the server they live in `$DATA/sources.env`, which `deploy/jschan/start.sh` exports to the API only.

---

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
```

`npm run dev` runs a single Vite process; the federated search API, image proxy, local index and crawler are a Vite middleware plugin (`server/api.ts`), so there is no second server to start. Production runs the same API without Vite: `npm run api` (`node --experimental-strip-types server/main.ts`, Node ≥ 22.15) listens on `127.0.0.1:4174` (`OPENCHAN_API_PORT`) and answers only `/api/*`.

```bash
npm run build      # tsc --noEmit && vite build
npm run preview    # serves dist + API on http://localhost:4173
npm start          # build, then preview
npm run typecheck
```

The index is stored in `data/index.db` (SQLite, gitignored; `OPENCHAN_DATA_DIR` moves it). Delete that file or use **Clear index** to start fresh. Search results, tags, boards and uploads are otherwise kept in your browser profile.

---

## Project map

```
server/
  api.ts        Vite plugin + routes: /api/search, /api/index/*, /api/web/*, /api/img, /api/sources, /api/health
  sources.ts    17 source adapters (12 live + 5 keyed), retry/cooldown, interleaving, maturity flags
  indexStore.ts Persistent local index (SQLite, data/index.db), scoring search, stats, auto-prune
  indexReader.ts Read-only connections on worker threads: searches never block the event loop
                 (the WAL checkpoint runs on a thread of its own too; /api/health reports loopLagMs)
  indexWriter.ts The index's writer thread: crawl results and quality checks are tagged, judged and
                 written there, in short transactions, never on the API's thread
  crawler.ts    Polite job queue over channels/queries, live progress + log, stop/clear hooks
  webCrawler.ts Indiscriminate BFS site crawler: robots.txt, image/link extraction, adult auto-tagging
  proxy.ts      Image relay (allowlist + any-host mode with Referer) with in-memory LRU cache
  util.ts       HTML cleaning, tag normalization, fetch helpers
src/
  App.tsx       Hash router: Discover, Boards, Vault, Index, and the three board editors
  pages/
    Discover.tsx        Hero, live mosaic, 30 mood packs with category tabs, search, filters, feed
    IndexPage.tsx       Channel + web crawl consoles, stats, source distribution, logs, index browse
    BoardsPage.tsx      Board gallery with live previews + starter board builder
    Library.tsx         Vault grid, tag filters, uploads
    MoodboardEditor.tsx Infinite canvas: tools, gestures, inspector, connectors, shortcuts
    StoryboardEditor.tsx Shot cards, drag reorder, present mode, sheet export
    ImageboardEditor.tsx Tag-filtered, sortable reference wall
  components/   Shell/sidebar, Rating (18+ gate), WebCrawlPanel, Lightbox, SaveDialog, ImagePicker, ImageTile, Masonry, Toasts, primitives
  lib/
    channels.ts   Categories + 30 crawl/index channels shared by server and UI
    webCrawl.ts   Adult-host/keyword detection + web crawler presets shared by server and UI
    store.tsx     Workspace state, persistence, undo/redo history, vault & boards API
    colors.ts     Palette engine, colour families, analysis store, mood tags
    export.ts     Canvas 2D renderers for moodboard, storyboard sheet, imageboard sheet
    boards.ts     Board/item factories, background presets, connector geometry, labels
    tags.ts       Mood packs, quick tags, shortcuts list
    api.ts        Client fetch + caches (search, index + web crawl status/start/stop/clear/browse, sources)
    image.ts      Same-origin image URLs, upload processing/downscaling
    uploads.ts    IndexedDB storage for uploaded images
    sources.ts    Client-side source labels, tints, blurbs
    router.ts     Hash routing helpers
    ui.tsx / ui-context.tsx   Toasts, overlays, lightbox/save-dialog wiring
```

### Data model (short version)

- `WorkspaceState` → `boards: Board[]`, `images: Record<id, SavedImage>`, `recentSearches`, `settings` (`matureEnabled`, …).
- `Board` is one shape for all three kinds: `items` + `connectors` + `bg` + `viewport` (moodboard), `shots` + `aspect` (storyboard), `imageIds` + `columns` (imageboard).
- `WebImage` is the normalized search result (`id`, `source`, `title`, `creator`, `license`, `pageUrl`, `thumbUrl`, `fullUrl`, `tags`, optional `palette`, `mature`, `indexed`). `SavedImage` extends it with `savedAt`, `customTags`, `autoTags`, `uploaded`.
- `IndexedImage` adds `indexedAt`, `queries[]`, `mature`. Stored in SQLite (`data/index.db`).
- Item kinds on the canvas: `image`, `note`, `text`, `swatch`, `frame`.

---

## Keyboard shortcuts (moodboard)

| Keys | Action |
| --- | --- |
| `V` / `H` | Select / Hand |
| `N` / `T` / `S` / `F` / `C` | Sticky note / Text / Swatch / Section frame / Connector |
| Space + drag, scroll, middle-mouse | Pan |
| ⌘/Ctrl + scroll or pinch | Zoom to pointer |
| ⇧ + drag | Marquee select |
| Double-click note or text | Edit inline |
| ⌘/Ctrl + Z, ⇧⌘/Ctrl + Z | Undo / redo |
| ⌘/Ctrl + D, C, V | Duplicate, copy, paste |
| ⌫ / Delete | Delete selection |
| Arrows (⇧ for 10px) | Nudge |
| `[` / `]` | Send backward / bring forward |
| ⌘/Ctrl + 0, +, − | Fit board, zoom in, zoom out |
| `?` | Shortcut cheatsheet |

Discover: `/` focuses search. Lightbox: `←` `→` browse, `Esc` closes. Present mode: `←` `→` navigate, `Space` play/pause, `Esc` exit.

---

## Android app (Capacitor)

OpenChan ships as a native Android shell (Capacitor 9) that bundles this exact UI in a full-screen WebView, so the phone app looks and feels identical to the Cosmos-style web app. It talks to your OpenChan server for search, crawling and the image cache (the server can run on your computer or a host).

```bash
npm run android:sync     # build web assets + copy them into android/
npm run android:apk      # assemble android/app/build/outputs/apk/debug/app-debug.apk
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

Requirements: JDK 21 (Capacitor 9 / AGP 9.4 compile with Java 21 — e.g. `export JAVA_HOME=/opt/homebrew/opt/openjdk@21`), Android SDK platform 37 + build-tools, and Gradle available via the wrapper (`android/gradlew`). The wrapper is pinned to Gradle 9.8.1 and uses the SDK path from `android/local.properties` (`sdk.dir=...`).

**Server connection.** The bundled UI defaults to `http://10.0.2.2:5173` (the host machine from an Android emulator). On a real phone, open the status dot → *Sources* → *Server connection*, enter your computer's LAN address (e.g. `http://192.168.1.20:5173`) or hosted domain, test it and save — or start the app with `?api=http://your-host:5173`. `androidScheme` is `http` and cleartext traffic is enabled so plain HTTP LAN servers work without mixed-content blocks. The web app and native app share the same workspace storage key, and server-side crawls/search results appear instantly in the app via the API.

---

## Deployment (Cloudflare Tunnel)

openchan runs behind a Cloudflare Worker (`deploy/cloudflare-worker/`) that owns the custom domains and reaches the origin through a Cloudflare Tunnel (Workers VPC binding), so the origin has no public inbound ports. On the origin: Anubis (:4173) → openchan-gate (:4180, Rust) → the web app, the Node search/image API (:4174) and jschan (:7000) with MongoDB and Redis. `deploy/jschan/install-userland.sh`, `setup.sh` and `start.sh` bring it up without root; `deploy/netcup.md` covers a systemd host. See [`deploy/README.md`](../deploy/README.md) for the architecture, privacy model, paths and update commands.

---

## Notes & limits

- **Source reality.** These are public APIs with varying rate limits and uptime. Openverse’s anonymous search quota is small (10/day — cached, and index hits cover gaps); Europeana’s demo key is shared; Wikimedia’s search backend occasionally returns “too busy”; The Met now and then 403s single object lookups. The server retries once, cools down on 429s, caches results for 10 minutes, and reports which sources sat out on each search and in the crawl log. Optional keyed sources stay hidden until their env vars are set.
- **The index is metadata, not a mirror.** It stores titles, tags, creators, licences, links, dimensions and palettes from the sources. Images are always loaded from (or proxied from) their origin, credited and linked. The channel crawler talks to the public APIs listed above; the web crawler fetches only the http(s) pages and image URLs you give it or that it follows from those seeds, and always respects `robots.txt` unless you turn that off.
- **Web crawl limits & speed.** Up to 96 seeds and 8 parallel crawl lanes (default 4) across hosts, with a polite 120 ms gap per host or the site’s `Crawl-delay`. Round-robin scheduling across seed sites, up to 5,000 pages, depth 8, 20,000 images per run; HTML capped at 5 MB per page, 15 s request timeout, tiny images (<64 px) and chrome/SVG icons skipped, up to 1,200 images per page, 500 links scanned and 120 priority links queued per page. Follows threads, attachments, pagination, `rel=next` and meta refresh; sparse seed sites also mine `robots.txt` sitemaps and `/sitemap.xml` (including sitemap indexes). Extracts `srcset`, lazy `data-*` sources, Open Graph/Twitter images, JSON-LD, CSS backgrounds, `<video poster>` and escaped URLs. Tracking query params are ignored when deduping. Login/register/cart/feed boilerplate is skipped. Always check a site’s terms before reusing crawled images — everything discovered is labelled “Source site — check terms”.
- **Image proxy cache.** `/api/img` keeps a three-tier cache: an in-memory LRU (320 MB of resized variants + 96 MB of raw upstream bytes), a persistent on-disk cache in `data/image-cache` (6 GB by default, set in Admin → Rules → Image cache size; least recently used out first), and browser HTTP caching (`immutable`, 1 year, strong ETag with 304 support, plus `X-Cache: memory|disk|miss` headers and `Access-Control-Allow-Origin`). Concurrent requests for the same image share one upstream fetch. In production builds a service worker (`public/sw.js`) adds a cache-first layer of up to 900 images for instant revisits.
- **Licences vary.** Every image displays its source licence and links to the source page. Some sources (Openverse, Flickr, Wallhaven, Open Library covers, album/podcast/TV/film artwork, non-public-domain Met works) require you to check the original terms before reuse; CC0 / Public Domain items from Cleveland, NASA, the Met and CC-licensed Openverse works are labelled explicitly.
- **Tagging is visual, not semantic.** Mood/colour tags come from pixel statistics; source tags come from the archives’ own metadata (plus book covers, TV genres, podcast categories, crawl queries in the index). It won’t recognise “a cat” unless the source tagged it — add your own tags for that.
- **Storage limits.** Workspace metadata uses `localStorage` (a few MB); uploads go to IndexedDB; each index is capped at 3,000,000 entries by default (Admin → Rules → Most pictures per index) and prunes the oldest a few hundred at a time; crawls pause when free disk drops below Admin → Rules → Keep free on disk. Clearing site data clears boards and vault; **Clear index** (or deleting `data/index.db*` while the server is stopped) clears the index.
- **Accounts are optional.** The studio keeps everything local to this browser profile and this project folder; on openchan.app an optional account only syncs Saved.
