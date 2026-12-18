#!/usr/bin/env bash
# Nightly OpenChan snapshot: MongoDB dump (gzip archive) + uploaded files + blocklist.
# Boards are public, so a snapshot is an export, not a secret; secrets.env is
# deliberately NOT included. Optional age encryption with AGE_RECIPIENT=age1...
# Scheduled by pm2 (ecosystem.openchan.config.js, app "backup", 03:30 daily).
set -euo pipefail

OPT="${OPT:-/work/opt}"
JSCHAN="${JSCHAN:-/work/jschan}"
DATA="${DATA:-/work/openchan-data}"
KEEP_DAYS="${KEEP_DAYS:-14}"
# shellcheck disable=SC1091
. "$OPT/env.sh"

OUT="$DATA/backups"
mkdir -p "$OUT"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
WORK=$(mktemp -d "$OUT/.tmp-XXXX")
trap 'rm -rf "$WORK"' EXIT

mongodump --quiet --uri mongodb://127.0.0.1:27017/jschan --gzip --archive="$WORK/jschan.mongo.archive.gz"
cp "$DATA/blocklist.txt" "$WORK/" 2>/dev/null || true
# accounts: consistent online copy of the SQLite db
[ -f "$DATA/accounts.sqlite" ] && python3 -c "import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d)" "$DATA/accounts.sqlite" "$WORK/accounts.sqlite"
tar -C "$JSCHAN/static" -cf "$WORK/files.tar" file
tar -C "$WORK" -czf "$OUT/openchan-$STAMP.tgz" .

if [ -n "${AGE_RECIPIENT:-}" ] && command -v age >/dev/null; then
  age -r "$AGE_RECIPIENT" -o "$OUT/openchan-$STAMP.tgz.age" "$OUT/openchan-$STAMP.tgz" && rm "$OUT/openchan-$STAMP.tgz"
fi

find "$OUT" -maxdepth 1 -name 'openchan-*.tgz*' -mtime +"$KEEP_DAYS" -delete
ls -lh "$OUT" | tail -n 3
# Restore: tar xzf openchan-<stamp>.tgz && mongorestore --drop --gzip --archive=jschan.mongo.archive.gz \
#          && tar -C $JSCHAN/static -xf files.tar && (cd $JSCHAN && npx gulp)
