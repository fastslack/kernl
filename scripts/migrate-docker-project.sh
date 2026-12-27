#!/usr/bin/env bash
#
# Copy the data of a Docker install from the `kernl-public` project to
# `lifekernl`. Optional: an install that keeps LIFEKERNL_PROJECT unset stays on
# its kernl-public volumes and needs none of this.
#
#   scripts/migrate-docker-project.sh            show what would be copied
#   scripts/migrate-docker-project.sh --apply    copy it
#
# It copies volumes, never moves or deletes: the old ones stay as they were, and
# removing LIFEKERNL_PROJECT from .env goes back to them. A volume whose copy
# finished is skipped, so running it again is safe; one that is not empty and
# was not finished by this script is refused. The old stack has to be stopped,
# or the database would be copied mid-write.
#
# FROM_PROJECT and TO_PROJECT override the two names.

set -Eeuo pipefail

FROM="${FROM_PROJECT:-kernl-public}"
TO="${TO_PROJECT:-lifekernl}"
IMAGE="${MIGRATE_IMAGE:-alpine:3.20}"
VOLUMES=(kernel-data mtw-torrents mtw-whatsapp-data neo4j-data neo4j-logs)
MARK=.lifekernl-volume-copied
APPLY=0

die() { echo "error: $*" >&2; exit 1; }

case "${1:-}" in
  "") ;;
  --apply) APPLY=1 ;;
  -h|--help) sed -n '2,/^$/p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) die "unknown argument '$1' (--apply, --help)" ;;
esac

docker info >/dev/null 2>&1 || die "docker daemon not reachable"
[[ "$FROM" != "$TO" ]] || die "both projects are '$FROM'"

exists() { docker volume inspect "$1" >/dev/null 2>&1; }
in_volume() { docker run --rm -v "$1:/v" "$IMAGE" sh -c "$2"; }

pending=()
for v in "${VOLUMES[@]}"; do
  exists "${FROM}_$v" || continue
  if exists "${TO}_$v"; then
    if in_volume "${TO}_$v" "test -e /v/$MARK"; then echo "done     ${TO}_$v"; continue; fi
    [[ -z "$(in_volume "${TO}_$v" 'ls -A /v')" ]] \
      || die "${TO}_$v already has data that this script did not finish copying — nothing was changed. If it is a copy cut short, remove that volume yourself and run this again"
  fi
  echo "to copy  ${FROM}_$v → ${TO}_$v"
  pending+=("$v")
done
((${#pending[@]})) || { echo "nothing to copy"; exit 0; }

running="$(docker ps --filter "label=com.docker.compose.project=$FROM" --format '{{.Names}}')"
if ((!APPLY)); then
  [[ -z "$running" ]] || echo "the $FROM stack is running: stop it before --apply (scripts/lifekernl.sh stop)"
  echo "nothing was changed; run again with --apply"
  exit 0
fi
[[ -z "$running" ]] || die "stop the $FROM stack first (scripts/lifekernl.sh stop); running: ${running//$'\n'/ }"

for v in "${pending[@]}"; do
  # Labelled as compose would, so it takes the volume as its own.
  exists "${TO}_$v" || docker volume create \
    --label "com.docker.compose.project=$TO" --label "com.docker.compose.volume=$v" "${TO}_$v" >/dev/null
  echo "copying  $v"
  docker run --rm -v "${FROM}_$v:/from:ro" -v "${TO}_$v:/to" "$IMAGE" \
    sh -c "cp -a /from/. /to/ && touch /to/$MARK" \
    || die "copying $v failed; the source is untouched. Remove ${TO}_$v and run this again"
done

cat <<MSG

Copied. The ${FROM} volumes are still there, unchanged.

  1. set LIFEKERNL_PROJECT=$TO in .env
  2. docker rm the stopped ${FROM}-* containers if their ports clash (volumes stay)
  3. start it: scripts/lifekernl.sh update --force, or docker compose up -d --build

To go back, remove that line from .env and start the stack again.
MSG
