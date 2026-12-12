#!/usr/bin/env bash
# Dumps the production database before a deploy lets the new backend migrate it.
#
# Migrations cannot be undone, so a deploy that cannot take this dump stops here (exit 1)
# rather than migrate without a way back. A dump counts only when pg_dump finished it: plain
# dumps end with "-- PostgreSQL database dump complete" (followed, since pg_dump 16.10 and
# 15.14, by a "\unrestrict" line). The newest KEEP dumps (default 5) are kept, readable by
# the deploy user only: they hold every farmer's personal data.
#
# Usage: pre-deploy-dump.sh <database container> <directory> [label]
#
# Restoring one (it replaces the whole database, so nothing may be using it):
#   1. Stop what writes to it:  docker compose ... stop backend agent-zero crew-ai discovery-scraper db-backup
#   2. Empty it:  docker exec ag-dashboard-db sh -c 'dropdb -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
#   3. Load it, stopping at the first error and keeping nothing if any statement fails:
#        gunzip -c <file> | docker exec -i ag-dashboard-db sh -c 'psql -v ON_ERROR_STOP=1 --single-transaction -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
#   4. Start the backend image that matches the restored schema: the deploy tags the one it
#      replaced as ag-extension-dashboard-backend:prev-stable (BACKEND_IMAGE_ID in .env).
# Piping a dump into psql without steps 1-2 does not restore anything: every statement fails
# against the existing tables, and psql still exits 0.
set -euo pipefail
umask 077

container="${1:?usage: pre-deploy-dump.sh <database container> <directory> [label]}"
dir="${2:?usage: pre-deploy-dump.sh <database container> <directory> [label]}"
label="${3:-deploy}"
keep="${KEEP:-5}"
[[ "$label" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "pre-deploy-dump.sh: label must be letters, digits, . _ or -" >&2; exit 2; }

mkdir -p "$dir"
out="$dir/$(date -u +%Y%m%d_%H%M%S)_${label}.sql.gz"
# A cancelled run leaves no half-written dump behind.
trap 'rm -f "$out.tmp"' EXIT
if docker exec "$container" sh -c 'pg_dump --no-owner -U "${POSTGRES_USER:-postgres}" "${POSTGRES_DB:-postgres}"' | gzip > "$out.tmp" \
  && gzip -dc "$out.tmp" | tail -n 20 | grep -q '^-- PostgreSQL database dump complete'; then
  mv "$out.tmp" "$out"
  echo "Database dumped before the deploy: $out ($(du -h "$out" | cut -f1))"
else
  echo "::error::The database could not be dumped before the deploy, so the new backend will not migrate it. Check the database container ($container) and the free disk space, then deploy again."
  exit 1
fi

ls -1t "$dir"/*.sql.gz 2>/dev/null | tail -n +"$((keep + 1))" | while IFS= read -r old; do
  rm -f -- "$old"
  echo "Removed an older pre-deploy dump: $old"
done
