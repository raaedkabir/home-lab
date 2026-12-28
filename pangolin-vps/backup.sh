#!/usr/bin/env bash
set -euo pipefail

# TrueNAS runs rsync over the same connection, and rsync needs stdin and stdout for itself
exec </dev/null >&2

cd "$(dirname "$0")"
./backup-pangolin.sh
./backup-addy.sh
