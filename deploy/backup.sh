#!/usr/bin/env bash
# Backups that are checked, encrypted and copied away from this server.
#   backup.sh          one backup now
#   backup.sh daily    one every 24 hours, and a full practice restore once a week
#   backup.sh check    restores the newest backup into a spare database and checks that the books balance
#   backup.sh list     what is kept, here and online
set -euo pipefail
umask 077
DIR=${BACKUP_DIR:-/backups}
KEEP=${KEEP_DAYS:-14}
ONLINE_KEEP=${ONLINE_KEEP_DAYS:-60}
REMOTE=${BACKUP_REMOTE:-}   # an rclone name and folder, such as drive:hesabu
export RCLONE_CONFIG=${RCLONE_CONFIG:-/config/rclone.conf}
[ -n "${BACKUP_PASSWORD:-}" ] || { echo "BACKUP_PASSWORD is missing from the settings." >&2; exit 1; }

# The password goes in through a pipe, so it never shows in a list of running programs.
lock()   { gpg --batch --quiet --yes --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 --s2k-mode 3 --s2k-count 65011712 --output "$2" "$1" 3<<<"$BACKUP_PASSWORD"; }
unlock() { gpg --batch --quiet --yes --pinentry-mode loopback --passphrase-fd 3 --decrypt --output "$2" "$1" 3<<<"$BACKUP_PASSWORD"; }
newest() { find "$DIR" -maxdepth 1 -name 'hesabu-*.dump.gpg' | sort | tail -n 1; }

once() {
  mkdir -p "$DIR"
  local name file; name="hesabu-$(date -u +%Y-%m-%d-%H%M%S).dump"; file="$DIR/$name"
  # Written under another name first, so a half-finished file is never mistaken for a backup.
  pg_dump --format=custom --file="$file.part" || { rm -f "$file.part"; return 1; }
  pg_restore --list "$file.part" | grep 'TABLE DATA public journal_lines' > /dev/null || { rm -f "$file.part"; echo "The backup is not complete." >&2; return 1; }
  lock "$file.part" "$file.gpg.part" || { rm -f "$file.part" "$file.gpg.part"; return 1; }
  rm -f "$file.part"
  mv "$file.gpg.part" "$file.gpg"
  echo "Backup written: $file.gpg"
  if [ -n "$REMOTE" ]; then
    rclone copy "$file.gpg" "$REMOTE/daily" || { echo "The copy to online storage failed." >&2; return 1; }
    # The first backup of each month is kept for good, because tax records must be kept for years.
    if [ -z "$(rclone lsf "$REMOTE/monthly" 2>/dev/null | grep "hesabu-$(date -u +%Y-%m)-" || true)" ]; then rclone copy "$file.gpg" "$REMOTE/monthly"; fi
    rclone delete "$REMOTE/daily" --min-age "${ONLINE_KEEP}d" || true
    echo "Copied to $REMOTE"
  else echo "Not copied online yet, because BACKUP_REMOTE is empty. A backup on the same server is lost with the server." >&2; fi
  # Old ones go only after a new one is safely there.
  find "$DIR" -maxdepth 1 \( -name 'hesabu-*.dump.gpg' -o -name 'hesabu-*.dump' \) -mtime "+$KEEP" -delete
}

# A backup nobody has restored is only a hope. This does the whole thing in a spare database.
check() {
  local file plain lines uneven; file=${1:-$(newest)}
  [ -n "$file" ] || { echo "There is no backup to check." >&2; return 1; }
  plain=$(mktemp); unlock "$file" "$plain" || { rm -f "$plain"; echo "The backup could not be opened with this password." >&2; return 1; }
  dropdb --if-exists hesabu_check; createdb hesabu_check
  if ! pg_restore --dbname=hesabu_check --exit-on-error --no-owner "$plain"; then rm -f "$plain"; dropdb --if-exists hesabu_check; echo "The backup did not restore." >&2; return 1; fi
  rm -f "$plain"
  lines=$(psql -d hesabu_check -Atc 'SELECT count(*) FROM journal_lines')
  uneven=$(psql -d hesabu_check -Atc 'SELECT count(*) FROM (SELECT entry_id FROM journal_lines GROUP BY entry_id HAVING sum(debit) <> sum(credit)) x')
  dropdb hesabu_check
  [ "$uneven" = 0 ] || { echo "Restored, but $uneven entries do not balance." >&2; return 1; }
  echo "Checked $(basename "$file"): it restores, and all $lines ledger lines balance."
}
# Tells a free watching service, such as healthchecks.io, that all is well. It emails you when it stops hearing from here.
tell() { if [ -n "${BACKUP_PING_URL:-}" ]; then curl -fsS -m 20 --retry 3 -o /dev/null "$BACKUP_PING_URL$1" || true; fi; }

case "${1:-once}" in
  daily)
    n=0
    while true; do
      if once && { [ $((n % 7)) -ne 0 ] || check; }; then n=$((n + 1)); tell ""; sleep 86400
      else echo "Backup failed. Trying again in 10 minutes." >&2; tell /fail; sleep 600; fi
    done ;;
  once) once ;;
  check) check "${2:-}" ;;
  unlock) unlock "$2" "$3" ;;
  list) ls -lh "$DIR"; if [ -n "$REMOTE" ]; then rclone lsl "$REMOTE"; fi ;;
  *) echo "Use: once, daily, check or list" >&2; exit 1 ;;
esac
