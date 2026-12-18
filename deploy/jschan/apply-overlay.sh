#!/usr/bin/env bash
# Apply OpenChan's jschan overlay (theme + navbar/footer/home templates) and
# settings, rebuild static output, and restart jschan. Idempotent; re-run after
# every jschan upgrade. The overlay only adds/replaces a few files, so upstream
# `git pull` in $JSCHAN stays clean except for those (git stash if needed).
set -euo pipefail

OPT="${OPT:-/work/opt}"
JSCHAN="${JSCHAN:-/work/jschan}"
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
. "$OPT/env.sh"

cp -R "$HERE/overlay/." "$JSCHAN/"
cp "$HERE/openchan-config.js" "$JSCHAN/openchan-config.js"
cd "$JSCHAN"
node openchan-config.js
# favicons from overlay/gulp/res/icons/master.png (uses realfavicongenerator's API; keep old icons if offline)
npx gulp generate-favicon >/dev/null 2>&1 || echo "favicon generation skipped"
npx gulp >/dev/null
# board settings are cached in redis; drop them so new settings apply now
# shellcheck disable=SC1091
. "${DATA:-/work/openchan-data}/secrets.env"
for k in $(redis-cli -a "$REDIS_PASSWORD" --no-auth-warning --scan --pattern 'board:*'); do
  redis-cli -a "$REDIS_PASSWORD" --no-auth-warning del "$k" >/dev/null
done
# pug templates are cached in memory: restart the jschan processes
pkill -f '[p]m2-runtime' || true
sleep 3
"$HERE/start.sh"
