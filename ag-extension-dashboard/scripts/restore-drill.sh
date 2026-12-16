#!/bin/sh
# Restore drill: proves the newest backup can actually be restored. Takes the newest
# dump (off-site when BACKUP_S3_BUCKET is set, else the local backups volume), restores
# it into a throwaway Postgres container, checks that the main tables have rows, and
# removes the container. Nothing touches the live database.
#
# Run on the server from ag-extension-dashboard/: sh scripts/restore-drill.sh
# Or pin an explicit pre-deploy dump: sh scripts/restore-drill.sh /absolute/path.sql.gz
# Reads the same BACKUP_* variables as the db-backup sidecar from .env.
set -eu
umask 077
# An optional absolute path pins a specific operator-approved pre-deploy dump.
DUMP=${1:-}
[ "$#" -le 1 ] || { echo "[drill] usage: restore-drill.sh [absolute-dump-path]" >&2; exit 2; }
case "$DUMP" in ""|/*) ;; *) echo "[drill] use an absolute dump path" >&2; exit 2;; esac
cd "$(dirname "$0")/.."
[ -f .env ] && set -a && . ./.env && set +a
WORK=$(mktemp -d)
NAME="restore-drill-$(basename "$WORK")"
STARTED=0
cleanup() {
  if [ "$STARTED" = 1 ]; then docker rm -fv "$NAME" >/dev/null 2>&1 || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

if [ -n "$DUMP" ]; then
  [ -f "$DUMP" ] || { echo "[drill] specified dump does not exist" >&2; exit 1; }
  cp "$DUMP" "$WORK/dump.sql.gz"
  echo "[drill] using explicitly selected dump: $(basename "$DUMP")"
elif [ -n "${BACKUP_S3_BUCKET:-}" ]; then
  echo "[drill] fetching newest off-site dump"
  docker run --rm -v "$WORK:/work" \
    -e AWS_ACCESS_KEY_ID="${BACKUP_S3_ACCESS_KEY_ID:-}" -e AWS_SECRET_ACCESS_KEY="${BACKUP_S3_SECRET_ACCESS_KEY:-}" \
    -e AWS_DEFAULT_REGION="${BACKUP_S3_REGION:-auto}" -e BACKUP_ENCRYPTION_PASSPHRASE \
    -e BUCKET="$BACKUP_S3_BUCKET" -e PREFIX="${BACKUP_S3_PREFIX:-db/}" -e ENDPOINT="${BACKUP_S3_ENDPOINT:-}" \
    alpine:3.20 sh -c '
      apk add --no-cache aws-cli openssl >/dev/null
      EP=""; [ -n "$ENDPOINT" ] && EP="--endpoint-url $ENDPOINT"
      LATEST=$(aws $EP s3 ls "s3://$BUCKET/$PREFIX" | awk "{print \$4}" | grep "\.sql\.gz\.enc$" | sort | tail -1)
      [ -n "$LATEST" ] || { echo "[drill] no off-site backups found" >&2; exit 1; }
      echo "[drill] newest: $LATEST"
      aws $EP s3 cp --only-show-errors "s3://$BUCKET/$PREFIX$LATEST" /work/dump.enc
      openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in /work/dump.enc -out /work/dump.sql.gz -pass env:BACKUP_ENCRYPTION_PASSPHRASE'
else
  echo "[drill] BACKUP_S3_BUCKET not set: using the newest local dump"
  VOLUME=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/backups"}}{{.Name}}{{end}}{{end}}' ag-dashboard-db-backup)
  [ -n "$VOLUME" ] || { echo "[drill] backup sidecar has no named backup volume" >&2; exit 1; }
  docker run --rm --network none -v "$VOLUME:/backups:ro" -v "$WORK:/work" alpine:3.20 \
    sh -c 'cp "$(ls -1 /backups/*.sql.gz | sort | tail -1)" /work/dump.sql.gz'
fi

# Never accept a truncated gzip stream or a dump without its completion marker.
gzip -t "$WORK/dump.sql.gz"
gzip -dc "$WORK/dump.sql.gz" > "$WORK/dump.sql"
tail -n 20 "$WORK/dump.sql" | grep -q '^-- PostgreSQL database dump complete' || {
  echo "[drill] FAILED: dump completion marker missing" >&2; exit 1;
}
echo "[drill] dump SHA-256: $(sha256sum "$WORK/dump.sql.gz" | cut -d' ' -f1)"

# Pin the actual deployed image ID (including PostGIS/pgvector), not a vanilla
# PostgreSQL tag. No live database mount, published port or shared network.
IMAGE=$(docker inspect --format '{{.Image}}' ag-dashboard-db)
[ -n "$IMAGE" ] || { echo "[drill] database image unavailable" >&2; exit 1; }
echo "[drill] database image: $IMAGE"
docker run -d --network none --name "$NAME" -e POSTGRES_PASSWORD=drill -e POSTGRES_DB=postgres "$IMAGE" >/dev/null
STARTED=1
READY=0
for _ in $(seq 1 30); do
  # The entrypoint starts a temporary socket-only server during init; TCP
  # readiness distinguishes it from the final server.
  if docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then READY=1; break; fi
  sleep 2
done
[ "$READY" = 1 ] || { echo "[drill] FAILED: isolated database not ready" >&2; exit 1; }
docker exec "$NAME" psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres -c 'CREATE DATABASE drill TEMPLATE template0;' >/dev/null
# Keep errors private: a dump error can contain data values. A single SQL
# failure must fail the entire drill, even if some main tables would load.
if ! docker exec -i "$NAME" psql -X -v ON_ERROR_STOP=1 --single-transaction -q -U postgres -d drill -f - < "$WORK/dump.sql" > "$WORK/restore.log" 2>&1; then
  echo "[drill] FAILED: SQL restore did not complete successfully" >&2
  exit 1
fi
COUNTS=$(docker exec "$NAME" psql -X -v ON_ERROR_STOP=1 -U postgres -d drill -Atc "SELECT (SELECT COUNT(*) FROM users) || ' users, ' || (SELECT COUNT(*) FROM farmers) || ' farmers, ' || (SELECT COUNT(*) FROM visits) || ' visits'")
echo "[drill] restored: $COUNTS"
USERS=$(echo "$COUNTS" | cut -d' ' -f1)
[ "${USERS:-0}" -gt 0 ] || { echo "[drill] FAILED: the restored database has no users" >&2; exit 1; }
echo "[drill] ok"
