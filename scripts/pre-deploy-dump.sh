#!/usr/bin/env bash
# Dumps the production database before a deploy lets the new backend migrate it.
#
# Migrations cannot be undone, so a deploy that cannot take this dump stops here (exit 1)
# rather than migrate without a way back. A dump counts only when pg_dump finished it:
# plain-format dumps end with "-- PostgreSQL database dump complete". The newest KEEP dumps
# (default 5) are kept; older ones are removed.
#
# Usage: pre-deploy-dump.sh <database container> <directory> [label]
# Restore: gunzip -c <file> | docker exec -i <database container> psql -U <user> -d <database>
set -euo pipefail

container="${1:?usage: pre-deploy-dump.sh <database container> <directory> [label]}"
dir="${2:?usage: pre-deploy-dump.sh <database container> <directory> [label]}"
label="${3:-deploy}"
keep="${KEEP:-5}"
[[ "$label" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "pre-deploy-dump.sh: label must be letters, digits, . _ or -" >&2; exit 2; }

mkdir -p "$dir"
out="$dir/$(date -u +%Y%m%d_%H%M%S)_${label}.sql.gz"
if docker exec -i "$container" sh -c 'pg_dump --no-owner -U "${POSTGRES_USER:-postgres}" "${POSTGRES_DB:-postgres}"' | gzip > "$out.tmp" \
  && gzip -dc "$out.tmp" | tail -n 5 | grep -q '^-- PostgreSQL database dump complete'; then
  mv "$out.tmp" "$out"
  echo "Database dumped before the deploy: $out ($(du -h "$out" | cut -f1))"
else
  rm -f "$out.tmp"
  echo "::error::The database could not be dumped before the deploy, so the new backend will not migrate it. Check the database container ($container) and the free disk space, then deploy again."
  exit 1
fi

ls -1t "$dir"/*.sql.gz 2>/dev/null | tail -n +"$((keep + 1))" | while IFS= read -r old; do
  rm -f -- "$old"
  echo "Removed an older pre-deploy dump: $old"
done
