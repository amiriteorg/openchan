#!/usr/bin/env bash
# One-time OpenChan/jschan bootstrap (no root). Run after install-userland.sh.
#   1. generates secrets → $DATA/secrets.env (chmod 600), jschan configs/secrets.js, $DATA/gate.env
#   2. npm ci + builds jschan, `gulp reset` (admin password → $DATA/admin-credentials.txt)
#   3. applies OpenChan global settings (openchan-config.js) and rebuilds HTML
# Re-running is refused once $DATA/.setup-done exists (gulp reset WIPES the database).
set -euo pipefail

OPT="${OPT:-/work/opt}"
JSCHAN="${JSCHAN:-/work/jschan}"
DATA="${DATA:-/work/openchan-data}"
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
. "$OPT/env.sh"
umask 077
mkdir -p "$DATA"/{mongo,redis,logs,pm2}

if [ -f "$DATA/.setup-done" ]; then
  echo "setup already done ($DATA/.setup-done). Refusing to wipe the database." >&2
  exit 1
fi

rnd() { head -c 32 /dev/urandom | base64 | tr -d '/+=\n' | head -c 40; }
if [ ! -f "$DATA/secrets.env" ]; then
  cat > "$DATA/secrets.env" <<EOF
REDIS_PASSWORD=$(rnd)
COOKIE_SECRET=$(rnd)
TRIPCODE_SECRET=$(rnd)
IP_HASH_SECRET=$(rnd)
POST_PASSWORD_SECRET=$(rnd)
GATE_IDENT_SECRET=$(rnd)
ANUBIS_KEY=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
EOF
  if [ -f /work/openchan/.tunnel-token ]; then
    echo "CLOUDFLARE_TUNNEL_TOKEN=$(tr -d '\r\n' < /work/openchan/.tunnel-token)" >> "$DATA/secrets.env"
  fi
fi
# shellcheck disable=SC1091
. "$DATA/secrets.env"

cat > "$DATA/gate.env" <<EOF
GATE_LISTEN=127.0.0.1:4180
JSCHAN_UPSTREAM=127.0.0.1:7000
JSCHAN_STATIC=$JSCHAN/static
GATE_IDENT_SECRET=$GATE_IDENT_SECRET
GATE_BLOCKLIST=$DATA/blocklist.txt
GATE_QUARANTINE_LOG=$DATA/logs/quarantine.jsonl
GATE_MAX_UPLOAD_MB=64
GATE_LOG=info
GATE_DB=$DATA/accounts.sqlite
STUDIO_UPSTREAM=127.0.0.1:4174
WEB_ROOT=/work/openchan-next/web/dist
EOF
[ -f "$DATA/blocklist.txt" ] || printf '# sha256:<hex> or dhash:<16 hex>, one per line. Reloaded every 30 s.\n' > "$DATA/blocklist.txt"

cat > "$JSCHAN/configs/secrets.js" <<EOF
module.exports = {
	dbURL: 'mongodb://127.0.0.1:27017/jschan',
	dbName: 'jschan',
	redis: { host: '127.0.0.1', port: '6379', password: '$REDIS_PASSWORD' },
	port: 7000,
	cookieSecret: '$COOKIE_SECRET',
	tripcodeSecret: '$TRIPCODE_SECRET',
	ipHashSecret: '$IP_HASH_SECRET',
	postPasswordSecret: '$POST_PASSWORD_SECRET',
	google: { siteKey: 'changeme', secretKey: 'changeme' },
	hcaptcha: { siteKey: '10000000-ffff-ffff-ffff-000000000001', secretKey: '0x0000000000000000000000000000000000000000' },
	yandex: { siteKey: 'changeme', secretKey: 'changeme' },
	debugLogs: false,
};
EOF

# pm2 ecosystem sized for a small box (stock file uses 75% of cores per app)
cat > "$JSCHAN/ecosystem.openchan.config.js" <<'EOF'
const base = { autorestart: true, watch: false, max_memory_restart: '1G', log_date_format: 'YYYY-MM-DD HH:mm:ss.SSS',
  env: { NODE_ENV: 'production' }, env_production: { NODE_ENV: 'production' } };
module.exports = { apps: [
  { ...base, name: 'build-worker', script: 'worker.js', instances: 2 },
  { ...base, name: 'chan', script: 'server.js', instances: 2, wait_ready: true, kill_timeout: 5000 },
  { ...base, name: 'schedules', script: 'schedules/index.js', instances: 1 },
  { name: 'backup', script: '/work/openchan-next/deploy/jschan/backup.sh', interpreter: 'bash',
    exec_mode: 'fork', autorestart: false, cron_restart: '30 3 * * *' },
] };
EOF
cp "$HERE/openchan-config.js" "$JSCHAN/openchan-config.js"
if [ -f "$HERE/master.png" ]; then cp "$HERE/master.png" "$JSCHAN/gulp/res/icons/master.png"; fi

# databases up (start.sh would also start jschan; we only want the stores here)
mongod --dbpath "$DATA/mongo" --bind_ip 127.0.0.1 --port 27017 --wiredTigerCacheSizeGB 1 \
  --fork --logpath "$DATA/logs/mongod.log" --quiet >/dev/null 2>&1 || true
pgrep -f "redis-server 127.0.0.1:6379" >/dev/null || redis-server --bind 127.0.0.1 --port 6379 \
  --requirepass "$REDIS_PASSWORD" --dir "$DATA/redis" --appendonly yes --daemonize yes --logfile "$DATA/logs/redis.log"
sleep 2

cd "$JSCHAN"
npm ci --no-audit --no-fund
npx gulp generate-favicon || echo "favicon generation skipped (offline API); default icons kept"
npx gulp reset 2>&1 | tee "$DATA/logs/reset.log"
grep -A2 'username: admin' "$DATA/logs/reset.log" > "$DATA/admin-credentials.txt" || true
sed -i 's/password: .*/password: <see admin-credentials.txt>/' "$DATA/logs/reset.log"
node openchan-config.js
npx gulp
touch "$DATA/.setup-done"
echo SETUP_OK
