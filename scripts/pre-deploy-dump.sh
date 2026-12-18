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
# Restore one with scripts/restore-dump.sh <database container> <file>: it loads the dump into a
# new database, checks it, and only then swaps it in, keeping the replaced database. (Piping a
# dump into psql over the existing database restores nothing: every statement fails against the
# existing tables, and psql still exits 0.)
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
# A failed migration rehearsal's full message (scripts/migration-rehearsal.sh) can quote the data too:
# it goes with the last dump of its label.
for kept in "$dir"/migration-rehearsal_*.log; do
  [ -e "$kept" ] || continue
  kept_label="${kept##*/migration-rehearsal_}"
  compgen -G "$dir/*_${kept_label%.log}.sql.gz" >/dev/null || rm -f -- "$kept"
done
