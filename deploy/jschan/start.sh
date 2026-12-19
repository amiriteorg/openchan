#!/usr/bin/env bash
# Start (idempotently) the whole OpenChan origin without root:
#   mongod + redis  →  jschan (pm2) :7000  →  openchan-api :4174  →  openchan-gate :4180  →  anubis :4173  →  cloudflared
# Safe to re-run any time (e.g. after a sandbox/VM restart).
set -euo pipefail

OPT="${OPT:-/work/opt}"
JSCHAN="${JSCHAN:-/work/jschan}"
DATA="${DATA:-/work/openchan-data}"
GATE_BIN="${GATE_BIN:-/work/openchan-next/gate/target/release/openchan-gate}"
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-/work/bin/cloudflared}"
# shellcheck disable=SC1091
. "$OPT/env.sh"
# shellcheck disable=SC1091
. "$DATA/secrets.env"
export PM2_HOME="$DATA/pm2"
mkdir -p "$DATA"/{mongo,redis,logs}

# Exact process-name checks (-x) so a shell whose command line merely mentions a
# service name can't be mistaken for the service itself.
upx() { pgrep -x "$1" >/dev/null 2>&1; }
up() { pgrep -f "$1" >/dev/null 2>&1; }

if ! upx mongod; then
  mongod --dbpath "$DATA/mongo" --bind_ip 127.0.0.1 --port 27017 --wiredTigerCacheSizeGB 1 \
    --fork --logpath "$DATA/logs/mongod.log" --quiet >/dev/null
fi

if ! upx redis-server; then
  redis-server --bind 127.0.0.1 --port 6379 --requirepass "$REDIS_PASSWORD" --dir "$DATA/redis" \
    --appendonly yes --daemonize yes --logfile "$DATA/logs/redis.log" --save 900 1
fi

for _ in $(seq 1 30); do
  redis-cli -a "$REDIS_PASSWORD" --no-auth-warning ping >/dev/null 2>&1 && break; sleep 0.5
done

cd "$JSCHAN"
# pm2-runtime runs in the foreground of its own session, so it survives the
# shell that started it (a pm2 *daemon* would be killed with the exec session).
if ! up "[p]m2-runtime"; then
  nohup setsid node_modules/.bin/pm2-runtime start ecosystem.openchan.config.js --env production \
    >> "$DATA/logs/jschan.log" 2>&1 < /dev/null &
fi

# The Node search/image API (/api/*) on :4174 behind the gate. Default: the
# standalone server (server/main.ts, process name `openchan-api`), always started.
# OPENCHAN_STUDIO=1 instead runs the legacy studio (vite preview: /feed/ + /api)
# on the same port; it needs a built $STUDIO_DIR/dist. Only one of the two can run.
STUDIO_DIR="${STUDIO_DIR:-/work/openchan}"
API_DIR="${API_DIR:-$STUDIO_DIR}"
API_PORT="${OPENCHAN_API_PORT:-4174}"
# optional API keys for image sources (ARENA_TOKEN, OPENVERSE_CLIENT_ID, …), exported to the API only
load_sources() {
  if [ -f "$DATA/sources.env" ]; then
    set -a
    # shellcheck disable=SC1091
    . "$DATA/sources.env"
    set +a
  fi
}
if [ "${OPENCHAN_STUDIO:-0}" = 1 ]; then
  if [ -d "$STUDIO_DIR/dist" ] && ! up "[v]ite.js preview --host 127.0.0.1 --port $API_PORT"; then
    (load_sources
     cd "$STUDIO_DIR" && OPENCHAN_BASE=/feed/ JSCHAN_URL=http://127.0.0.1:4180 \
      nohup setsid node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port "$API_PORT" --strictPort \
      >> "$DATA/logs/studio.log" 2>&1 < /dev/null &)
  fi
elif ! upx openchan-api; then
  (load_sources
   # image resizing (sharp) and file work run on libuv's pool, 4 threads by default: one per core instead
   cores=$(nproc 2>/dev/null || echo 4)
   cd "$API_DIR" && OPENCHAN_API_PORT="$API_PORT" JSCHAN_URL=http://127.0.0.1:4180 \
    UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-$(( cores > 4 ? cores : 4 ))}" \
    nohup setsid node --experimental-strip-types server/main.ts \
    >> "$DATA/logs/api.log" 2>&1 < /dev/null &)
fi

if ! upx openchan-gate; then
  set -a
  # shellcheck disable=SC1091
  . "$DATA/gate.env"
  set +a
  # the legacy studio's /feed/ pages are only served when it runs (else /feed/ → /)
  if [ "${OPENCHAN_STUDIO:-0}" = 1 ]; then export STUDIO_FEED=1; fi
  nohup setsid "$GATE_BIN" >> "$DATA/logs/gate.log" 2>&1 < /dev/null &
fi

# Anubis (proof-of-work bot check, challenges only the account pages) in front
# of the gate: cloudflared → :4173 anubis → :4180 gate.
# shellcheck disable=SC2012  # newest versioned install dir; names are ours
ANUBIS_BIN="${ANUBIS_BIN:-$(ls -d "$OPT"/anubis/anubis-*/bin/anubis 2>/dev/null | tail -1)}"
if [ -x "$ANUBIS_BIN" ] && ! upx anubis; then
  BIND=127.0.0.1:4173 TARGET=http://127.0.0.1:4180 METRICS_BIND=127.0.0.1:9091 \
  POLICY_FNAME="$(cd "$(dirname "$0")" && pwd)/anubis-policy.yaml" ED25519_PRIVATE_KEY_HEX="$ANUBIS_KEY" \
  REDIRECT_DOMAINS=openchan.app COOKIE_SAME_SITE=Lax COOKIE_HTTP_ONLY=true SERVE_ROBOTS_TXT=false SLOG_LEVEL=WARN \
    nohup setsid "$ANUBIS_BIN" >> "$DATA/logs/anubis.log" 2>&1 < /dev/null &
fi

if [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ] && [ -x "$CLOUDFLARED_BIN" ] && ! pgrep -x cloudflared >/dev/null; then
  nohup setsid "$CLOUDFLARED_BIN" tunnel --no-autoupdate run --token "$CLOUDFLARE_TUNNEL_TOKEN" \
    >> "$DATA/logs/cloudflared.log" 2>&1 < /dev/null &
fi

for _ in $(seq 1 40); do
  curl -fsS -m 2 http://127.0.0.1:4180/.gate/health 2>/dev/null && { echo; exit 0; }
  printf . ; sleep 1
done
echo "gate not healthy yet; see $DATA/logs" >&2
exit 1
