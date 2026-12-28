#!/usr/bin/env bash
# Nightly OpenChan snapshot: MongoDB dump (gzip archive) + uploaded files + blocklist
# + accounts db + the Node API's small data (public.json; not the image cache).
# The search indexes (index.db, index-adult.db, many GB) are rebuilt by crawling, so only index.db can
# be included, with BACKUP_INDEX=1: it needs that much free space again, twice.
# The snapshot is SENSITIVE: it holds moderation data (bans, reports, deleted posts,
# IP-hash cloaks), account password/session hashes and board ownership. So it is
# age-encrypted by default: set AGE_RECIPIENT=age1... (BACKUP_ALLOW_PLAINTEXT=1 to
# opt out, e.g. for a one-off migration copy). secrets.env is deliberately NOT included.
# Optional off-box copy: RSYNC_TARGET=user@host:/path/ (rsync over ssh).
# Settings come from the environment or $DATA/backup.env (sourced if present).
# Scheduled by pm2 (ecosystem.openchan.config.js, app "backup", 03:30 daily).
set -euo pipefail
umask 077

OPT="${OPT:-/work/opt}"
JSCHAN="${JSCHAN:-/work/jschan}"
DATA="${DATA:-/work/openchan-data}"
# the Node API checkout and its data dir (index.db, public.json, image-cache/)
API_DATA="${API_DATA:-${API_DIR:-${STUDIO_DIR:-/work/openchan}}/data}"
KEEP_DAYS="${KEEP_DAYS:-14}"
# userland toolchain paths (absent on a root box with system packages)
# shellcheck disable=SC1091
if [ -f "$OPT/env.sh" ]; then . "$OPT/env.sh"; fi
# settings for the nightly pm2 run (AGE_RECIPIENT, RSYNC_TARGET, KEEP_DAYS, BACKUP_INDEX): $DATA/backup.env
if [ -f "$DATA/backup.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$DATA/backup.env"
  set +a
fi

if [ -n "${AGE_RECIPIENT:-}" ]; then
  command -v age >/dev/null || { echo "backup: AGE_RECIPIENT is set but 'age' is not installed" >&2; exit 1; }
elif [ "${BACKUP_ALLOW_PLAINTEXT:-0}" != 1 ]; then
  echo "backup: refusing to write an unencrypted backup; set AGE_RECIPIENT=age1... (or BACKUP_ALLOW_PLAINTEXT=1)" >&2
  exit 1
fi

OUT="$DATA/backups"
mkdir -p "$OUT"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
WORK=$(mktemp -d "$OUT/.tmp-XXXX")
trap 'rm -rf "$WORK" "$OUT"/openchan-*.part' EXIT

# Consistent online copy of a live SQLite db (WAL-safe: SQLite's backup API).
sqlite_copy() {
  if command -v sqlite3 >/dev/null; then
    sqlite3 "$1" ".backup '$2'"
  elif command -v python3 >/dev/null; then
    python3 -c "import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close()" "$1" "$2"
  else
    echo "backup: need sqlite3 or python3 to copy $1" >&2
    return 1
  fi
}

mongodump --quiet --uri mongodb://127.0.0.1:27017/jschan --gzip --archive="$WORK/jschan.mongo.archive.gz"
if [ -f "$DATA/blocklist.txt" ]; then cp "$DATA/blocklist.txt" "$WORK/"; fi
if [ -f "$DATA/accounts.sqlite" ]; then sqlite_copy "$DATA/accounts.sqlite" "$WORK/accounts.sqlite"; fi
if [ -d "$API_DATA" ]; then
  mkdir -p "$WORK/api-data"
  if [ "${BACKUP_INDEX:-0}" = 1 ] && [ -f "$API_DATA/index.db" ]; then sqlite_copy "$API_DATA/index.db" "$WORK/api-data/index.db"; fi
  # the small live databases (canvases, apps, …), each copied consistently
  for db in "$API_DATA"/*.db; do
    case "$(basename "$db")" in index*.db | '*.db') continue ;; esac
    sqlite_copy "$db" "$WORK/api-data/$(basename "$db")"
  done
  # everything else small (public.json, …). Left out: the image cache, both indexes (many GB) and
  # models/ and imports/, which are downloaded again. The API writes here all the time, and tar
  # exits 1 for "file changed as we read it": that is fine, anything above 1 is not.
  rc=0
  tar -C "$API_DATA" --exclude=./image-cache --exclude=./models --exclude=./imports --exclude='*.db' --exclude='*.db-*' --exclude='*.tmp' --exclude='index.json.*' \
    -cf "$WORK/api-data.tar" . || rc=$?
  [ "$rc" -le 1 ] || exit "$rc"
  tar -C "$WORK/api-data" -xf "$WORK/api-data.tar"
  rm "$WORK/api-data.tar"
fi
tar -C "$JSCHAN/static" -cf "$WORK/files.tar" file

if [ -n "${AGE_RECIPIENT:-}" ]; then
  NAME="openchan-$STAMP.tgz.age"
  tar -C "$WORK" -czf - . | age -r "$AGE_RECIPIENT" -o "$OUT/$NAME.part"
else
  NAME="openchan-$STAMP.tgz"
  tar -C "$WORK" -czf "$OUT/$NAME.part" .
fi
mv "$OUT/$NAME.part" "$OUT/$NAME"

find "$OUT" -maxdepth 1 -name 'openchan-*.tgz*' -mtime +"$KEEP_DAYS" -delete
ls -lh "$OUT/$NAME"

if [ -n "${RSYNC_TARGET:-}" ]; then
  rsync -a --partial "$OUT/$NAME" "$RSYNC_TARGET"
fi
# Restore: age -d -i key.txt openchan-<stamp>.tgz.age | tar xz   (or tar xzf openchan-<stamp>.tgz)
#   mongorestore --drop --gzip --archive=jschan.mongo.archive.gz && tar -C $JSCHAN/static -xf files.tar
#   cp accounts.sqlite blocklist.txt $DATA/ ; cp -a api-data/. <api checkout>/data/ ; (cd $JSCHAN && npx gulp)
#   (stop openchan-gate and openchan-api while copying their databases back)
