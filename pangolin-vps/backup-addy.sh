#!/usr/bin/env bash
set -euo pipefail
umask 077

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# A plain copy of a database in use can be damaged, so export it as the MariaDB docs describe:
# https://mariadb.com/kb/en/container-backup-and-restoration/
docker exec addy-db sh -c 'mariadb-dump -u root -p"$MARIADB_ROOT_PASSWORD" --single-transaction anonaddy' \
  > "$tmp/anonaddy.sql"

tar --numeric-owner -czf "$tmp/addy.tar.gz" --exclude=addy/{db,redis,data/postfix/queue} \
  -C /opt addy -C "$tmp" anonaddy.sql

mkdir -p /var/backups/vps
mv "$tmp/addy.tar.gz" /var/backups/vps
