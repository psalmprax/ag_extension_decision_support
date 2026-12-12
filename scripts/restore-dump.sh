#!/usr/bin/env bash
# Restores a dump made by pre-deploy-dump.sh or the daily backup service in place of the
# database, without ever leaving it empty or half loaded. The dump is loaded into a new
# database in one transaction, checked, and only then swapped in: both renames happen in one
# transaction. The database it replaces is kept under another name until someone drops it.
#
# Before running it, stop everything that writes to the database (the backend, the agents and
# db-backup): it refuses while anyone else is connected. Afterwards, start the backend image
# that matches the restored schema (the deploy tags the one it replaced as
# ag-extension-dashboard-backend:prev-stable; BACKEND_IMAGE_ID in .env picks the image).
#
# Usage: restore-dump.sh <database container> <dump file (.sql.gz)>
set -euo pipefail

container="${1:?usage: restore-dump.sh <database container> <dump file>}"
dump="${2:?usage: restore-dump.sh <database container> <dump file>}"
[ -f "$dump" ] || { echo "restore-dump.sh: no such file: $dump" >&2; exit 2; }
if ! gzip -dc "$dump" | tail -n 20 | grep -q '^-- PostgreSQL database dump complete'; then
  echo "::error::$dump is not a finished dump, so nothing was changed."
  exit 1
fi

db=$(docker exec "$container" sh -c 'printf %s "${POSTGRES_DB:-postgres}"')
[[ "$db" =~ ^[A-Za-z0-9_]+$ ]] || { echo "restore-dump.sh: unexpected database name: $db" >&2; exit 2; }
restore="${db}_restore"
kept="${db}_before_restore_$(date -u +%Y%m%d%H%M%S)"

# SQL on standard input, as the container's database owner; $1 is the database to connect to.
psql_in() {
  docker exec -i "$container" sh -c "psql -v ON_ERROR_STOP=1 -qtA -U \"\${POSTGRES_USER:-postgres}\" -d $1"
}
# People and programs connected to either database. Autovacuum workers are left out: they show
# up on a freshly loaded database, and DROP DATABASE and RENAME stop them by themselves.
others() {
  echo "SELECT count(*) FROM pg_stat_activity WHERE datname IN ('$db', '$restore') AND backend_type = 'client backend' AND pid <> pg_backend_pid();" | psql_in postgres
}

busy=$(others)
if [ "$busy" != 0 ]; then
  echo "::error::$busy sessions are connected to $db: stop the backend, the agents and db-backup first. Nothing was changed."
  exit 1
fi

printf 'SET client_min_messages = warning;\nDROP DATABASE IF EXISTS "%s";\n' "$restore" | psql_in postgres
echo "CREATE DATABASE \"$restore\";" | psql_in postgres
echo "Loading $dump into $restore..."
if ! gzip -dc "$dump" | docker exec -i "$container" sh -c "psql -v ON_ERROR_STOP=1 --single-transaction -q -U \"\${POSTGRES_USER:-postgres}\" -d $restore" >/dev/null; then
  printf 'SET client_min_messages = warning;\nDROP DATABASE IF EXISTS "%s";\n' "$restore" | psql_in postgres
  echo "::error::The dump did not load, so $db was not changed."
  exit 1
fi

tables=$(echo "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';" | psql_in "$restore")
if [ "$tables" -lt 1 ]; then
  printf 'SET client_min_messages = warning;\nDROP DATABASE IF EXISTS "%s";\n' "$restore" | psql_in postgres
  echo "::error::The restored database has no tables, so $db was not changed."
  exit 1
fi

busy=$(others)
if [ "$busy" != 0 ]; then
  printf 'SET client_min_messages = warning;\nDROP DATABASE IF EXISTS "%s";\n' "$restore" | psql_in postgres
  echo "::error::$busy sessions connected to $db while the dump loaded: stop them and run this again. Nothing was changed."
  exit 1
fi
if ! printf 'ALTER DATABASE "%s" RENAME TO "%s";\nALTER DATABASE "%s" RENAME TO "%s";\n' "$db" "$kept" "$restore" "$db" \
  | docker exec -i "$container" sh -c 'psql -v ON_ERROR_STOP=1 --single-transaction -q -U "${POSTGRES_USER:-postgres}" -d postgres'; then
  # Someone connected at the last moment: the renames rolled back together.
  printf 'SET client_min_messages = warning;\nDROP DATABASE IF EXISTS "%s";\n' "$restore" | psql_in postgres || true
  echo "::error::Someone connected to $db as it was being swapped, so it was not changed. Stop them and run this again."
  exit 1
fi

echo "Restored $dump into $db ($tables tables). The database it replaced is kept as $kept; drop it once the site works: DROP DATABASE \"$kept\";"
