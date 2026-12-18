#!/usr/bin/env bash
# Start the OpenChan origin (Vite preview server + Cloudflare Tunnel) on the interim origin.
# Run from the project root after `npm ci && npm run build`.
set -euo pipefail

cd "$(dirname "$0")/.."
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-/work/bin/cloudflared}"
PORT="${PORT:-4173}"
LOG_DIR="${LOG_DIR:-.}"
mkdir -p data
if [ -z "${CLOUDFLARE_TUNNEL_TOKEN:-}" ] && [ -f .tunnel-token ]; then
  CLOUDFLARE_TUNNEL_TOKEN="$(tr -d '\r\n' < .tunnel-token)"
fi

if ! pgrep -f "vite.js preview --host 0.0.0.0 --port ${PORT}" >/dev/null 2>&1; then
  nohup setsid node node_modules/vite/bin/vite.js preview --host 0.0.0.0 --port "${PORT}" \
    >> "${LOG_DIR}/server.log" 2>&1 < /dev/null &
fi

if [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ] && [ -x "${CLOUDFLARED_BIN}" ]; then
  if ! pgrep -x cloudflared >/dev/null 2>&1; then
    nohup setsid "${CLOUDFLARED_BIN}" tunnel --no-autoupdate run --token "${CLOUDFLARE_TUNNEL_TOKEN}" \
      >> "${LOG_DIR}/cloudflared.log" 2>&1 < /dev/null &
  fi
fi

sleep 2
curl -fsS "http://127.0.0.1:${PORT}/api/health"
