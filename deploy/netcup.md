# Moving OpenChan to netcup (production box)

Domains, DNS, TLS and the edge Worker stay untouched:
`ochan.app` / `openchan.app` → Worker `openchan-edge` → tunnel `openchan`
(`<tunnel-id>`) → origin `127.0.0.1:4173` (openchan-gate).
When the netcup VPS is ready it replaces the interim origin as the tunnel origin.

Layout on the box: `/opt/openchan/{gate,jschan,data,deploy}`, user `openchan`.

## 1. Base setup (Debian 13 / Ubuntu 24.04, as root)

```bash
adduser --system --group --home /opt/openchan --shell /bin/bash openchan
apt-get update && apt-get install -y curl ca-certificates git build-essential python3 \
  redis-server graphicsmagick imagemagick ffmpeg fontconfig fonts-dejavu-core age ufw
# Node 22 LTS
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
rsync -a <repo>/gate <repo>/deploy ./          # from the dev machine
(cd gate && cargo build --release)
# setup.sh is path-driven; it also writes data/secrets.env, data/gate.env, jschan/configs/secrets.js.
# Skip its userland mongod/redis start lines on a root box (systemd runs them).
OPT=/opt/openchan/opt JSCHAN=/opt/openchan/jschan DATA=/opt/openchan/data deploy/jschan/setup.sh
```

To carry over the live data instead of starting fresh, run `deploy/jschan/backup.sh` on the old origin, copy the
`openchan-<stamp>.tgz` here, then:

```bash
tar xzf openchan-<stamp>.tgz -C /tmp/oc && mongorestore --drop --gzip --archive=/tmp/oc/jschan.mongo.archive.gz
tar -C /opt/openchan/jschan/static -xf /tmp/oc/files.tar && cp /tmp/oc/blocklist.txt /opt/openchan/data/
(cd /opt/openchan/jschan && npx gulp)
```

Copy `secrets.env` from the old origin too (same cookie/tripcode/ip-hash secrets keep sessions, tripcodes and
ban cloaks stable). Fix the `backup` path in `jschan/ecosystem.openchan.config.js` to
`/opt/openchan/deploy/jschan/backup.sh` and `GATE_BIN`/paths in `data/gate.env`.

## 3. Services

```bash
cp deploy/openchan-gate.service deploy/jschan.service deploy/cloudflared-openchan.service /etc/systemd/system/
echo "CLOUDFLARE_TUNNEL_TOKEN=<token>" > /etc/openchan.env && chmod 600 /etc/openchan.env
systemctl daemon-reload
systemctl enable --now jschan openchan-gate
curl -fsS http://127.0.0.1:4173/.gate/health
systemctl enable --now cloudflared-openchan
```

Cutover: stop `cloudflared` on the old origin (`pkill -x cloudflared`), start the netcup one, verify
`https://openchan.app/.gate/health`. Keep only one connector per tunnel token. No DNS/Worker change.

## 4. Backups

pm2 runs `deploy/jschan/backup.sh` nightly at 03:30 (mongodump + files + blocklist, 14-day rotation).
Set `AGE_RECIPIENT=age1…` in the unit or ecosystem env to encrypt, and `rsync` `data/backups/` off-box
(e.g. a second box over your private network) from cron.

## 5. Zero-log / privacy check

- Worker drops every `cf-*`, `x-forwarded-for`, `x-real-ip`, `true-client-ip`; forwards only HMAC-keyed
  `x-client-cell` (/24 or /48) and `x-client-id` (address), or `x-client-tor` for Tor exits.
- openchan-gate strips any client-supplied identity headers, derives a pseudonymous ULA IPv6
  (`gate/src/ident.rs`) and keeps no access log.
- jschan: `dontStoreRawIps: true` → posts carry only a hash cloak of the pseudonym.
- Audit: `journalctl -u openchan-gate -u jschan -u cloudflared-openchan --since -1h` shows no client
  addresses; `mongosh jschan --eval 'db.posts.findOne({}, {ip:1})'` shows only `….IP6` cloaks.
