#!/usr/bin/env bash
set -euo pipefail
umask 077

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# A plain copy of a database in use can be damaged, so export it as the SQLite docs describe:
# https://www.sqlite.org/lang_vacuum.html#vacuuminto (Python has SQLite built in)
python3 -c 'import sqlite3, sys; sqlite3.connect(sys.argv[1], uri=True).execute("VACUUM INTO ?", sys.argv[2:])' \
  'file:/opt/pangolin/config/db/db.sqlite?mode=ro' "$tmp/db.sqlite"

# Pangolin's docs recommend a copy of the whole folder, not only of config:
# https://docs.pangolin.net/self-host/how-to-update#before-you-update
tar --numeric-owner -czf "$tmp/pangolin.tar.gz" --exclude='pangolin/config/db/*' \
  -C /opt pangolin -C "$tmp" db.sqlite

mkdir -p /var/backups/vps
mv "$tmp/pangolin.tar.gz" /var/backups/vps
