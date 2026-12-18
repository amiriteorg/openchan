#!/usr/bin/env bash
# OpenChan nightly backup: pulls the running server's JSON snapshot (index +
# public boards + mod log) and optionally encrypts it with age, keeping 14 days.
#
# Cron / systemd timer example (as the openchan user):
#   17 3 * * *  /opt/openchan/deploy/backup.sh >> /var/log/openchan-backup.log 2>&1
#
# Optional env:
#   OPENCHAN_URL       default http://127.0.0.1:4173
#   BACKUP_DIR         default /opt/openchan/backups
#   AGE_RECIPIENT      age public key; when set, writes .json.age instead of .json
#   BACKUP_KEEP_DAYS   default 14
set -euo pipefail

URL="${OPENCHAN_URL:-http://127.0.0.1:4173}"
DIR="${BACKUP_DIR:-/opt/openchan/backups}"
KEEP="${BACKUP_KEEP_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$DIR"
TMP="$DIR/openchan-$STAMP.json.tmp"
OUT="$DIR/openchan-$STAMP.json"

curl -fsS --max-time 120 "$URL/api/backup.json" -o "$TMP"
mv "$TMP" "$OUT"

if [ -n "${AGE_RECIPIENT:-}" ] && command -v age >/dev/null 2>&1; then
  age -r "$AGE_RECIPIENT" -o "$OUT.age" "$OUT"
  rm -f "$OUT"
  OUT="$OUT.age"
fi

find "$DIR" -maxdepth 1 -name 'openchan-*' -type f -mtime "+$KEEP" -delete
echo "backup ok: $OUT ($(wc -c < "$OUT" | tr -d ' ') bytes)"
