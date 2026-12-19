# OpenChan deployment — jschan behind openchan-gate (Rust)

OpenChan is live at **https://openchan.app** and **https://ochan.app** (`www.` 301s to the apex).

```
browser ──► Cloudflare Worker `openchan-edge`  (custom domains, HTTPS, edge cache: files, CSS/JS, /api/img)
              │  client IP → keyed hashes x-client-cell / x-client-id (IP itself never forwarded)
              ▼  Workers VPC → Cloudflare Tunnel (cloudflared, outbound-only)
         Anubis  :4173          (Techaro proof-of-work check — deploy/jschan/anubis-policy.yaml)
              │  challenges only /account + sign-up/sign-in endpoints; denies AI crawlers; else pass-through
              ▼
         openchan-gate  :4180   (Rust/axum — gate/)
              │  /auth/…      → accounts (SQLite: passkeys via webauthn-rs, Argon2id passwords, sessions)
              │  /            → web app (web/dist, served from disk)      ← the product: Feed · Boards · Saved
              │  /_/…         → web app assets (hashed, immutable)
              │  /api/…       → openchan-api: search + image proxy (Node, :4174, server/main.ts)
              │  /feed/…      → legacy studio, only if it runs on :4174 instead (OPENCHAN_STUDIO=1)
              │  everything else → jschan: static html/json/files from disk, dynamic via :7000
              │  uploads: SHA-256 + dHash blocklist → 403 before jschan · pseudonymous IPv6 · no access log
              ▼
         jschan 1.7.3  :7000   (pm2-runtime) → MongoDB 7 · Redis 8 (localhost)
```

**One app, three views.** `web/` (React, ~78 KB gz) is the front door: a masonry Feed (open-web search
merged with images posted to the boards), Boards (catalog masonry → thread view with inline posting
through jschan's `/forms/` endpoint), and Saved (on-device). jschan's own pages stay available as the
"classic" view for reports, moderation and admin, restyled by the overlay in `jschan/overlay/`
(theme `openchan`, navbar/footer/home templates) — apply with `jschan/apply-overlay.sh`.

## Sources, quality and speed

- **26 live sources** behind `/api/search`, including open protocols: Bluesky (AT Protocol), Mastodon
  tag timelines (mastodon.social, mastodon.online, mas.to), Pixelfed, Lemmy (via lemmy.ml), Misskey.io,
  Are.na design channels, Wellcome Collection, Poly Haven, plus the museum/stock/media sources and
  OpenChan's own boards. Fediverse images live on any instance, so they go through `/api/img?any=1`.
- **Deadline:** search answers after `SEARCH_DEADLINE_MS` (2.5 s); slower sources keep running and land
  in the index (partial responses are cached for 45 s only). Pages are capped at 240 images.
- **Prewarm:** the 21 topic chips are refreshed in the background every ~25 min (35 min cache).
- **Quality probe** (`server/quality.ts`): every indexed image is downloaded once (≤30 MB) to measure
  real pixels, sharpness (Laplacian variance), compression (bits/pixel), colourfulness, graphic-vs-photo,
  alpha, dominant colour and a 64-bit dHash → score 0–100, tier, and tags (`4k`, `sharp`, `blurry`,
  `graphic`, `panorama`, colour names…). Near-duplicates (Hamming ≤ 4) are hidden behind the better copy.
  `/api/index/search?minQuality=60&sort=quality&tier=excellent`, status at `/api/index/quality`.
- **SSRF guard:** every server-side fetch of a user- or source-supplied URL (`safeFetch`) resolves DNS,
  refuses private/loopback/link-local/metadata ranges and re-checks each redirect hop.
- **Admin-only API writes:** non-GET `/api/*` (crawl, clear, retag) needs a signed-in account listed in
  `GATE_ADMIN_USERS` (comma-separated, in `gate.env`).

- **Deduplication** (`src/lib/dedupe.ts`, tested by `npm run test:dedupe`): one canonical key per
  picture — size variants, proxy/media-proxy wrappers, federated copies and tracking params fold
  together. Used when merging sources, across result pages, on index insert (duplicates collapse on
  load) and in the client feed/Saved/collections. The image cache is content-addressed: variants are
  stored once per SHA-256 of the source bytes; URLs are aliases.

## Boards from the app

Signed-in accounts create boards from **Boards → New board** or the post sheet's **Post to ▾ → Create a
board**. The gate validates the address (1–16 a–z0–9, reserved names refused), applies
`GATE_BOARDS_PER_USER` (default 3; admins unlimited) and one board per hour, then creates it in jschan
with the site admin session (`JSCHAN_ADMIN_USER` / `JSCHAN_ADMIN_PASSWORD` in `gate.env`, server-side
only). Ownership is stored in `accounts.sqlite` (`boards` table).

## Accounts (optional, anonymous)

No email, phone or IP; posting is never linked to an account — it only syncs Saved. Sign up with a
passkey (WebAuthn, user verification required) and/or a username + password (Argon2id m=19 MiB t=2 p=1).
Sessions: 256-bit token in an `HttpOnly; Secure; SameSite=Lax` cookie (`oc_session`, 30 days), stored
as SHA-256 only, stripped before anything is proxied to jschan or the API. State-changing calls must
be JSON with an `Origin` of https://openchan.app; limits: 40 auth calls / 10 min per network cell,
10 sign-in attempts / 15 min per username. `ochan.app` 301s to `openchan.app` so passkeys have one
relying party. Data: `/work/openchan-data/accounts.sqlite` (include it in backups).

## Where things live (interim origin: HOME=/work, no root)

| Path | What |
|---|---|
| `/work/opt` | userland toolchain from [`jschan/install-userland.sh`](jschan/install-userland.sh): Node 22, MongoDB 7 + tools, Redis/GraphicsMagick/ImageMagick/ffmpeg (dpkg-extracted debs), Rust; `env.sh` sets paths |
| `/work/jschan` | jschan checkout (unmodified upstream + `configs/secrets.js`, `ecosystem.openchan.config.js`, `openchan-config.js`) |
| `/work/openchan-next` | this repo's `gate/` (built at `gate/target/release/openchan-gate`) and `deploy/jschan/` scripts |
| `/work/openchan-data` | `secrets.env`, `gate.env`, `blocklist.txt`, `admin-credentials.txt` (all 600), `mongo/`, `redis/`, `logs/`, `backups/` |
| `/work/openchan` | full repo checkout running the Node search/image API: `node --experimental-strip-types server/main.ts` (process name `openchan-api`, 127.0.0.1:4174, data in `data/`: `index.db`, `public.json`, `image-cache/`). `API_DIR` in start.sh |
| `/work/openchan-next/web/dist` | the web app build (`WEB_ROOT` in `gate.env`) |

## Operations

```bash
# start / heal everything (idempotent; run after any restart of the sandbox or VM)
/work/openchan-next/deploy/jschan/start.sh

# health
curl -s https://openchan.app/.gate/health      # 503 + "degraded": ["jschan"|"api"] if a part is down
curl -s http://127.0.0.1:4174/api/health       # the API alone (on the box)
curl -s https://openchan.app/.gate/whoami      # your own pseudonym (never a real IP)

# logs
tail -f /work/openchan-data/logs/{gate,jschan,api}.log

# block a file: append a line, picked up within 30 s (no restart)
echo 'sha256:<64 hex>  # reason/ticket' >> /work/openchan-data/blocklist.txt
echo 'dhash:<16 hex>   # near-duplicate match, distance ≤ 4' >> /work/openchan-data/blocklist.txt
# blocked attempts → /work/openchan-data/logs/quarantine.jsonl (hashes + target only, never the file)

# backups (also nightly 03:30 via pm2): mongodump + files + blocklist + accounts + API data
# (the multi-GB search index only with BACKUP_INDEX=1),
# age-encrypted, 14-day rotation. Needs AGE_RECIPIENT (env or /work/openchan-data/backup.env);
# optional RSYNC_TARGET=user@host:/path/ copies each snapshot off the box.
/work/openchan-next/deploy/jschan/backup.sh
```

Admin: log in at `https://openchan.app/login.html` as `admin`; the password is in
`/work/openchan-data/admin-credentials.txt`. Change it and enable 2FA in *Account* on first login.
Global settings that OpenChan relies on are applied by [`jschan/openchan-config.js`](jschan/openchan-config.js)
(`dontStoreRawIps`, `x-real-ip`/`x-country-code` headers, referer check for the four hosts,
block bypass forced for anonymizers only, anonymous board creation disabled for the pilot).

## Updating

- **Web app:** `npm ci && npm run build:app` (→ `web/dist`), copy `web/dist` to `/work/openchan-next/web/dist`. No restart.
- **API (server/):** in `/work/openchan`: `git pull --ff-only && npm ci`, then
  `pkill -x openchan-api; /work/openchan-next/deploy/jschan/start.sh` (SIGTERM drains in-flight requests ≤ 10 s).
  Needs Node ≥ 22.15 (type stripping + `module.registerHooks`). Switching from the old vite-preview studio:
  `pkill -f '[v]ite.js preview --host 127.0.0.1 --port 4174'` first, or the API can't bind :4174.
- **jschan look:** edit `deploy/jschan/overlay/…`, then `deploy/jschan/apply-overlay.sh` on the box (bump `?v=oc3` in `overlay/views/includes/head.pug` when the theme changes).

- **Gate:** copy `gate/` to `/work/openchan-next/gate`, `cargo build --release` (source `/work/opt/env.sh`),
  then `pkill -x openchan-gate && /work/openchan-next/deploy/jschan/start.sh`. Downtime ≈ 1 s.
  The gate refuses to start without `GATE_IDENT_SECRET` (unless `GATE_DEV=1`) and listens on 127.0.0.1:4180 by
  default (`GATE_LISTEN`). Check without printing it: `grep -c '^GATE_IDENT_SECRET=.\{16,\}' /work/openchan-data/gate.env` → `1`.
- **jschan:** follow upstream's update notes in `/work/jschan` (`git pull`, `npm ci`, `npx gulp migrate && npx gulp`),
  then `pkill -f '[p]m2-runtime' && start.sh`.
- **Worker:** `cd deploy/cloudflare-worker && CLOUDFLARE_ACCOUNT_ID=<your account id> npx wrangler deploy` (copy `wrangler.example.toml` to `wrangler.toml` and fill in your tunnel ID first).
  Secret `CELL_SALT` keys the IP hashes (`npx wrangler secret put CELL_SALT`); without it the Worker answers
  500 "misconfigured". `npx wrangler secret list` shows whether it is set. Rotating it resets every ban and rate limit.

## Fresh install (any Debian 13 box, no root needed)

```bash
deploy/jschan/install-userland.sh       # toolchain → /work/opt
git clone --depth 1 https://gitgud.io/fatchan/jschan.git /work/jschan
(cd gate && cargo build --release)      # or copy the repo to /work/openchan-next first
npm ci && npm run build:app             # API deps + web app → web/dist (WEB_ROOT); API_DIR = this checkout
deploy/jschan/setup.sh                  # secrets, npm ci, gulp reset (WIPES DB, refuses to re-run), OpenChan config
# Anubis: unpack a release tarball from github.com/TecharoHQ/anubis/releases into /work/opt/anubis/
#   (start.sh runs /work/opt/anubis/anubis-*/bin/anubis if present)
deploy/jschan/start.sh
```

On a box with root (netcup), see [`netcup.md`](netcup.md) for the systemd variant.

## Licensing note

jschan is AGPL-3.0. OpenChan runs it unmodified (configuration only); if its source is ever patched,
the modified source must be offered to users (e.g. a link in the footer). `openchan-gate` is declared
AGPL-3.0 too.
