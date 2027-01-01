#!/bin/sh
# Starts as root only to hand the data folder to the chosen user, then gives up root for good.
set -eu
if [ "$(id -u)" = 0 ]; then
  ids="${PUID:-1000}:${PGID:-1000}"
  case "$ids" in *[!0-9:]*) echo "PUID and PGID must be numbers, not \"$ids\"" >&2; exit 1 ;; esac
  # Only Lattitude's own files, in case the folder is shared with something else.
  for file in /data /data/lattitude.db /data/lattitude.db-wal /data/lattitude.db-shm; do
    if [ -e "$file" ] && [ "$(stat -c %u:%g "$file")" != "$ids" ]; then
      chown "$ids" "$file" || echo "Could not give $file to $ids" >&2
    fi
  done
  if ! su-exec "$ids" true 2>/dev/null; then
    echo "Lattitude cannot switch to user $ids. Add the cap_add lines from the current compose.yaml" >&2
    exit 1
  fi
  exec su-exec "$ids" "$@"
fi
exec "$@"
