#!/usr/bin/env bash
# Replaces everything in the database with a backup: deploy/restore.sh deploy/backups/hesabu-….dump.gpg
set -euo pipefail
file=$(realpath "${1:?Give the backup file to restore}")
cd "$(dirname "$0")"
read -r -p "This replaces ALL current data with $(basename "$file"). Type RESTORE to go on: " answer
[ "$answer" = RESTORE ] || { echo "Nothing was changed."; exit 1; }
docker compose exec -T backup bash /backup.sh once || echo "The current data could not be copied first. Going on, because you may be restoring after a crash." >&2
cp "$file" backups/restoring.gpg; trap 'rm -f backups/restoring.gpg backups/restoring.dump' EXIT
case "$file" in
  *.gpg) docker compose exec -T backup bash /backup.sh unlock /backups/restoring.gpg /backups/restoring.dump ;;
  *) mv backups/restoring.gpg backups/restoring.dump ;; # made before backups were encrypted
esac
docker compose stop app
docker compose exec -T backup pg_restore -d hesabu --clean --if-exists --single-transaction --exit-on-error /backups/restoring.dump
docker compose up -d
echo "Restored."
