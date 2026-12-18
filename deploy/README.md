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
              │  /api/…       → search + image proxy (Node, :4174)       ← open-web sources + chan images
              │  /feed/…      → legacy studio (moodboard editors, crawler) on :4174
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

## Accounts (optional, anonymous)

No email, phone or IP; posting is never linked to an account — it only syncs Saved. Sign up with a
passkey (WebAuthn, user verification required) and/or a username + password (Argon2id m=19 MiB t=2 p=1).
Sessions: 256-bit token in an `HttpOnly; Secure; SameSite=Lax` cookie (`oc_session`, 30 days), stored
as SHA-256 only, stripped before anything is proxied to jschan or the studio. State-changing calls must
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
| `/work/openchan` | the Node search/image API + legacy studio (vite preview on :4174, `OPENCHAN_BASE=/feed/`) |
| `/work/openchan-next/web/dist` | the web app build (`WEB_ROOT` in `gate.env`) |

## Operations

```bash
# start / heal everything (idempotent; run after any restart of the sandbox or VM)
/work/openchan-next/deploy/jschan/start.sh

# health
curl -s https://openchan.app/.gate/health      # backend_up, blocklist_entries, files_scanned/blocked
curl -s https://openchan.app/.gate/whoami      # your own pseudonym (never a real IP)

# logs
tail -f /work/openchan-data/logs/{gate,jschan}.log

# block a file: append a line, picked up within 30 s (no restart)
echo 'sha256:<64 hex>  # reason/ticket' >> /work/openchan-data/blocklist.txt
echo 'dhash:<16 hex>   # near-duplicate match, distance ≤ 4' >> /work/openchan-data/blocklist.txt
# blocked attempts → /work/openchan-data/logs/quarantine.jsonl (hashes + target only, never the file)

# backups (also nightly 03:30 via pm2): mongodump + files + blocklist, 14-day rotation
/work/openchan-next/deploy/jschan/backup.sh
```

Admin: log in at `https://openchan.app/login.html` as `admin`; the password is in
`/work/openchan-data/admin-credentials.txt`. Change it and enable 2FA in *Account* on first login.
Global settings that OpenChan relies on are applied by [`jschan/openchan-config.js`](jschan/openchan-config.js)
(`dontStoreRawIps`, `x-real-ip`/`x-country-code` headers, referer check for the four hosts,
block bypass forced for anonymizers only, anonymous board creation disabled for the pilot).

## Updating

- **Web app:** `npx vite build --config web/vite.config.ts`, copy `web/dist` to `/work/openchan-next/web/dist`. No restart.
- **jschan look:** edit `deploy/jschan/overlay/…`, then `deploy/jschan/apply-overlay.sh` on the box (bump `?v=oc3` in `overlay/views/includes/head.pug` when the theme changes).

- **Gate:** copy `gate/` to `/work/openchan-next/gate`, `cargo build --release` (source `/work/opt/env.sh`),
  then `pkill -x openchan-gate && /work/openchan-next/deploy/jschan/start.sh`. Downtime ≈ 1 s.
- **jschan:** follow upstream's update notes in `/work/jschan` (`git pull`, `npm ci`, `npx gulp migrate && npx gulp`),
  then `pkill -f '[p]m2-runtime' && start.sh`.
- **Worker:** `cd deploy/cloudflare-worker && CLOUDFLARE_ACCOUNT_ID=<your account id> npx wrangler deploy` (copy `wrangler.example.toml` to `wrangler.toml` and fill in your tunnel ID first`.
  Secret `CELL_SALT` keys the IP hashes; rotating it resets every ban and rate limit.

## Fresh install (any Debian 13 box, no root needed)

```bash
deploy/jschan/install-userland.sh       # toolchain → /work/opt
git clone --depth 1 https://gitgud.io/fatchan/jschan.git /work/jschan
(cd gate && cargo build --release)      # or copy the repo to /work/openchan-next first
deploy/jschan/setup.sh                  # secrets, npm ci, gulp reset (WIPES DB, refuses to re-run), OpenChan config
deploy/jschan/start.sh
```

On a box with root (netcup), see [`netcup.md`](netcup.md) for the systemd variant.

## Licensing note

jschan is AGPL-3.0. OpenChan runs it unmodified (configuration only); if its source is ever patched,
the modified source must be offered to users (e.g. a link in the footer). `openchan-gate` is declared
AGPL-3.0 too.
