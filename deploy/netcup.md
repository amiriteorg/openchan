# Moving OpenChan to netcup (production box)

Domains, DNS, TLS and the edge Worker stay untouched:
`ochan.app` / `openchan.app` → Worker `openchan-edge` → tunnel `openchan`
(`<tunnel-id>`) → origin `127.0.0.1:4173` (Anubis → openchan-gate :4180 → jschan :7000 / openchan-api :4174).
When the netcup VPS is ready it replaces the interim origin as the tunnel origin.

Layout on the box: `/opt/openchan/{app,gate,jschan,data,deploy,opt}`, user `openchan`. `app` is a full checkout
of this repo (Node API + web app build); `gate` and `deploy` are copies of its subfolders.

## 1. Base setup (Debian 13 / Ubuntu 24.04, as root)

```bash
adduser --system --group --home /opt/openchan --shell /bin/bash openchan
apt-get update && apt-get install -y curl ca-certificates git build-essential python3 \
  redis-server graphicsmagick imagemagick ffmpeg fontconfig fonts-dejavu-core age ufw
# Node 22 LTS (≥ 22.15: the API runs TypeScript directly via type stripping)
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs
# MongoDB 7 (official repo, see mongodb.com/docs/manual/tutorial/install-mongodb-on-debian/)
#   apt-get install -y mongodb-org && systemctl enable --now mongod   (bindIp 127.0.0.1)
# Redis: set `requirepass <REDIS_PASSWORD from data/secrets.env>` in /etc/redis/redis.conf, bind 127.0.0.1
# cloudflared (pkg.cloudflare.com) and Rust (rustup, as the openchan user)
```

Zero open inbound ports (SSH via Tailscale is outbound-initiated):

```bash
ufw default deny incoming && ufw default allow outgoing && ufw allow in on tailscale0 && ufw enable
```

## 2. Build and configure (as `openchan`)

```bash
cd /opt/openchan
git clone --depth 1 https://gitgud.io/fatchan/jschan.git jschan
git clone <repo-url> app                         # this repo
rsync -a app/gate app/deploy ./
(cd gate && cargo build --release)
(cd app && npm ci && npm run build:app && mkdir -p data)   # API deps; web app → app/web/dist; API data dir
# Anubis (github.com/TecharoHQ/anubis/releases, linux-amd64 tarball; verify its checksum):
mkdir -p opt/anubis && tar -xzf anubis-<ver>-linux-amd64.tar.gz -C opt/anubis \
  && ln -sfn "anubis-<ver>-linux-amd64/bin" opt/anubis/bin  # → opt/anubis/bin/anubis (the unit's ExecStart)
# setup.sh is path-driven; it also writes data/secrets.env, data/gate.env, jschan/configs/secrets.js.
# Skip its userland mongod/redis start lines on a root box (systemd runs them).
OPT=/opt/openchan/opt JSCHAN=/opt/openchan/jschan DATA=/opt/openchan/data deploy/jschan/setup.sh
```

To carry over the live data instead of starting fresh, run `deploy/jschan/backup.sh` on the old origin, copy the
`openchan-<stamp>.tgz.age` here, then (services stopped):

```bash
mkdir -p /tmp/oc && age -d -i <identity-file> openchan-<stamp>.tgz.age | tar xz -C /tmp/oc
mongorestore --drop --gzip --archive=/tmp/oc/jschan.mongo.archive.gz
tar -C /opt/openchan/jschan/static -xf /tmp/oc/files.tar
cp /tmp/oc/blocklist.txt /tmp/oc/accounts.sqlite /opt/openchan/data/
cp -a /tmp/oc/api-data/. /opt/openchan/app/data/          # index.db, public.json
(cd /opt/openchan/jschan && npx gulp) && rm -rf /tmp/oc
```

Copy `secrets.env` from the old origin too (same cookie/tripcode/ip-hash secrets keep sessions, tripcodes and
ban cloaks stable). In `jschan/ecosystem.openchan.config.js` point the `backup` app at
`/opt/openchan/deploy/jschan/backup.sh` and give it `env: { DATA: '/opt/openchan/data', JSCHAN: '/opt/openchan/jschan' }`, and in `data/gate.env` set `WEB_ROOT=/opt/openchan/app/web/dist`
(`STUDIO_UPSTREAM=127.0.0.1:4174`, `GATE_LISTEN=127.0.0.1:4180`). The gate refuses to start without
`GATE_IDENT_SECRET`; check without printing it: `grep -c '^GATE_IDENT_SECRET=.\{16,\}' data/gate.env` → `1`.
The API's data lives in `app/data/` (`index.db`, `public.json`, `image-cache/`; the cache refills itself).

## 3. Services

```bash
cd /opt/openchan/deploy
cp jschan.service openchan-api.service openchan-gate.service anubis-openchan.service \
   cloudflared-openchan.service /etc/systemd/system/
echo "CLOUDFLARE_TUNNEL_TOKEN=<token>" > /etc/openchan.env && chmod 600 /etc/openchan.env
systemctl daemon-reload
systemctl enable --now jschan openchan-api openchan-gate anubis-openchan
curl -fsS http://127.0.0.1:4180/.gate/health   # gate: 200 only when jschan and the API are both up
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4173/   # through Anubis
systemctl enable --now cloudflared-openchan
```

Cutover: stop `cloudflared` on the old origin (`pkill -x cloudflared`), start the netcup one, verify
`https://openchan.app/.gate/health`. Keep only one connector per tunnel token. No DNS/Worker change.

## 4. Updating

```bash
cd /opt/openchan/app && git pull --ff-only && npm ci && npm run build:app   # web app: live at once
systemctl restart openchan-api                                              # API (server/)
rsync -a gate deploy /opt/openchan/ && (cd /opt/openchan/gate && cargo build --release) \
  && systemctl restart openchan-gate                                        # gate
```

## 5. Backups

pm2 runs `deploy/jschan/backup.sh` nightly at 03:30: mongodump + files + blocklist + `accounts.sqlite` + the API's
`public.json` (and `index.db` with `BACKUP_INDEX=1`; `API_DATA=/opt/openchan/app/data`), 14-day rotation. It is age-encrypted and refuses to run
without a recipient. Put the settings in `data/backup.env` (sourced by the script, so the pm2 job sees them):

```bash
AGE_RECIPIENT=age1…                              # public key; keep the identity file OFF this box
API_DATA=/opt/openchan/app/data
RSYNC_TARGET=backup@<backup-host>:/srv/openchan/ # optional off-box copy over ssh
BACKUP_INDEX=1                                   # optional: include the search index (several GB; rebuildable by crawling)
```

SQLite files are copied with the online backup API (`sqlite3` CLI, else `python3`), so the copy is consistent
while the gate and API keep writing.

## 6. Zero-log / privacy check

- Worker drops every `cf-*`, `x-forwarded-for`, `x-real-ip`, `true-client-ip`; forwards only HMAC-keyed
  `x-client-cell` (/24 or /48) and `x-client-id` (address), or `x-client-tor` for Tor exits.
- openchan-gate strips any client-supplied identity headers, derives a pseudonymous ULA IPv6
  (`gate/src/ident.rs`) and keeps no access log.
- jschan: `dontStoreRawIps: true` → posts carry only a hash cloak of the pseudonym.
- Audit: `journalctl -u openchan-gate -u openchan-api -u jschan -u cloudflared-openchan --since -1h` shows no client
  addresses; `mongosh jschan --eval 'db.posts.findOne({}, {ip:1})'` shows only `….IP6` cloaks.
