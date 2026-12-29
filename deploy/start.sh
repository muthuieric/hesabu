#!/usr/bin/env bash
# First time: deploy/start.sh books.example.com     Later, to update after copying in new files: deploy/start.sh
set -euo pipefail
cd "$(dirname "$0")"
umask 077
if [ ! -f .env ]; then
  domain=${1:?Give your domain the first time, such as: deploy/start.sh books.example.com}
  cat > .env <<EOF
# Made by start.sh. Keep a copy somewhere safe: without APP_SECRET, saved M-Pesa and KRA keys cannot be read.
DOMAIN=$domain
APP_SECRET=$(openssl rand -hex 32)
APP_DB_PASSWORD=$(openssl rand -hex 24)
OWNER_DB_PASSWORD=$(openssl rand -hex 24)
BUSINESS_TIMEZONE=Africa/Nairobi
KEEP_DAYS=14
# Backups are encrypted with this. Keep a copy away from this server, because a backup cannot be opened without it.
BACKUP_PASSWORD=$(openssl rand -hex 24)
# Where backups are copied, such as drive:hesabu. deploy/online-backup.sh sets this up for free.
BACKUP_REMOTE=
# Optional: an address from healthchecks.io (free), which emails you if backups stop.
BACKUP_PING_URL=
# Needed for "Forgot your password?" and for emailing invoices. Your email provider gives you these.
SMTP_URL=
MAIL_FROM=
# An email address or WhatsApp number shown to visitors who want an invitation.
CONTACT=
# Your company and address, for the terms and privacy pages:
OPERATOR_NAME=
OPERATOR_ADDRESS=
# Needed for business logos. Cloudinary shows it under Settings, API Keys: cloudinary://key:secret@cloud-name
CLOUDINARY_URL=
ANTHROPIC_API_KEY=
EOF
  echo "Settings were written to deploy/.env. Add your email details there, then run this again."
fi
mkdir -p backups rclone
# Settings that newer versions need.
grep -q '^BACKUP_PASSWORD=.' .env || { echo "BACKUP_PASSWORD=$(openssl rand -hex 24)" >> .env; echo "A backup password was added to deploy/.env. Keep a copy of that file away from this server."; }
docker compose up -d --build
echo "Hesabu is starting at https://$(grep ^DOMAIN= .env | cut -d= -f2)"
echo "People join by invitation. To let yourself in the first time:"
echo "  cd deploy && docker compose exec app node dist/auth/invite-cli.js you@example.com --operator"
grep -q '^BACKUP_REMOTE=.' .env || echo "Backups stay on this server for now. To copy them to free online storage: deploy/online-backup.sh"
