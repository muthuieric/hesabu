#!/usr/bin/env bash
# Connects free online storage for backups. Google Drive gives 15 GB at no cost, which is years of books for a small business.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
mkdir -p rclone
echo "Next, rclone asks some questions. Choose: n (new), name it drive, pick Google Drive, leave the client fields empty,"
echo "choose access 3 (only the files it makes itself), and answer n to automatic config. It then shows a command to run on your own computer to sign in."
docker compose run --rm -it --entrypoint rclone backup config
grep -q '^BACKUP_REMOTE=' .env && sed -i 's|^BACKUP_REMOTE=.*|BACKUP_REMOTE=drive:hesabu|' .env || echo 'BACKUP_REMOTE=drive:hesabu' >> .env
docker compose up -d backup
docker compose exec backup bash /backup.sh once
docker compose exec backup bash /backup.sh check
docker compose exec backup bash /backup.sh list
