#!/usr/bin/env bash
# On the sandbox's host: bring OpenChan back after Docker (re)starts, e.g. a package upgrade or a reboot.
# Run by openchan-up.service, only when docker.service starts, so a deliberate `docker stop` stays stopped.
set -uo pipefail
ID="${1:-3a912e639b}"
NAME="invincible-sbx-$ID"
WORK="/var/lib/invincible-workspaces/$ID"

# without its disk mounted the VM would start on an empty /work
for _ in $(seq 1 120); do mountpoint -q "$WORK" && break; sleep 5; done
mountpoint -q "$WORK" || { echo "$WORK is not mounted; not starting $NAME"; exit 1; }

running() { [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = true ]; }

if ! running && ! docker start "$NAME"; then
  # a killed VM leaves its runtime folders behind, and they block the next start ("file exists").
  # They are moved aside, and only once nothing of the old VM is alive.
  full=$(docker inspect -f '{{.Id}}' "$NAME") || exit 1
  [ "${#full}" = 64 ] || exit 1
  if pgrep -f "$full" >/dev/null; then echo "the old VM is still alive; not touching it"; exit 1; fi
  aside="/root/stale-$ID-$(date +%s)"; mkdir -p "$aside"; n=0
  for p in /run/containerd/io.containerd.runtime.v2.task/moby /var/lib/containerd/io.containerd.runtime.v2.task/moby /run/vc/sbs /run/vc/vm; do
    n=$((n + 1)); [ -e "$p/$full" ] && mv "$p/$full" "$aside/$n"
  done
  docker start "$NAME" || exit 1
fi

for _ in $(seq 1 30); do docker exec "$NAME" true 2>/dev/null && break; sleep 2; done
# idempotent: starts only what isn't running
docker exec "$NAME" bash /work/openchan-next/deploy/jschan/start.sh
