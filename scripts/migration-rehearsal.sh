#!/usr/bin/env bash
# Rehearses a deploy's database migrations before the deploy changes the database or replaces the
# backend.
#
# Restores the pre-deploy dump into a throwaway Postgres container started from the live database's
# own image, with no network and a named volume of its own, after copying the live cluster's roles
# (without passwords). There it creates the extensions both deploys create before migrating, runs
# the new backend image's `prisma migrate deploy`, then the new backend's start-up schema check
# (dist/scripts/checkSchemaReadiness.js), and removes the container and its volume before it passes
# (a copy left behind would hold the farmers' data, and disk space the live migrations may need).
# The live database is only read (its user, size and roles), and the copy's writes and write-ahead
# log stay out of the live database server. The copy still uses the host's memory, CPU and disk: its
# processes have a higher out-of-memory score than the live ones, so the kernel prefers them when
# memory runs short, but that is a preference, not a guarantee, and a live service can still be
# stopped. The backend steps run in the throwaway's network namespace, which holds nothing but
# loopback, so they reach only the copy. One rehearsal runs at a time on a server (a lock: the
# copy's names are fixed). Any failure exits non-zero, and the deploy stops before it changes
# anything else. The isolation follows ag-extension-dashboard/scripts/restore-drill.sh.
#
# Deploy logs are public, so nothing that can quote the database's data is printed: a failed restore
# shows only its line in the dump, failed migrations only Prisma's error code and the migration's
# name, and a failed start-up check only the check's own reason. The full message is kept beside
# the dump on the server, for as long as a dump of that label is (scripts/pre-deploy-dump.sh).
#
# Usage, from ag-extension-dashboard/:
#   [BUILT_BACKEND_IMAGE=<image> [RUNNING_BACKEND_IMAGE=<image id>]] \
#     migration-rehearsal.sh <database container> <dump directory> <dump label> <compose file>...
# It rehearses the newest <dump directory>/*_<dump label>.sql.gz (scripts/pre-deploy-dump.sh names
# dumps so) with the backend image the compose files resolve, by the image's ID, and on a pass
# records that ID in <dump directory>/rehearsed-backend-image; the deploys check the backend's tag
# against it before they start the backend (scripts/rehearsed-backend-image.sh verify). With
# BUILT_BACKEND_IMAGE set, the image must be the one this deploy built: a BACKEND_IMAGE_ID left in
# .env would otherwise start, and be rehearsed with, an older image. With RUNNING_BACKEND_IMAGE (the
# running backend's image) set too, any end other than a pass (a failure, or a signal) points
# BUILT_BACKEND_IMAGE's tag back at it; when it is empty (no backend running), the rehearsal warns
# instead. REHEARSAL_LOCK names the lock's file and REHEARSAL_LOCK_WAIT how many seconds to wait for
# another rehearsal (default 900).
# shellcheck disable=SC2016 # the single-quoted scripts run inside containers, where they expand
set -euo pipefail
exec </dev/null # nothing here reads the caller's input, which may be the rest of a deploy script

isolated=ag-migration-rehearsal-db
isolated_backend=ag-migration-rehearsal-backend
data_volume=ag-migration-rehearsal-data
helper="$(dirname -- "${BASH_SOURCE[0]}")/rehearsed-backend-image.sh"
work=""
started=0
passed=0
# The copy's container and volume, by exact name: prints those that exist; fails when Docker cannot say.
copy_parts() {
  docker ps -aq --filter "name=^/$isolated\$" && docker volume ls -q --filter "name=^$data_volume\$"
}
# Succeeds only when Docker says that neither the copy's container nor its volume is left.
remove_copy() {
  local parts
  docker rm -f "$isolated_backend" >/dev/null 2>&1 || true
  parts=$(copy_parts) || return 1
  if [ -n "$parts" ]; then
    docker rm -fv "$isolated" >/dev/null 2>&1 || true
    docker volume rm "$data_volume" >/dev/null 2>&1 || true
  fi
  parts=$(copy_parts) || return 1
  [ -z "$parts" ]
}
# On every exit, set before anything can stop the rehearsal: unless it passed, point the backend's
# tag back at the running image (the deploy built and tagged its images first, and a later
# `docker compose up` must not start, and migrate the live database with, an image that failed or
# was never rehearsed); remove the copy; only then print, since the log may be gone with the
# deploy's session. A signal is handled once the step running then has ended (each has a time
# limit); only a kill -9 skips this, and the next rehearsal removes what it left.
cleanup() {
  local notes=() restored
  if [ "$passed" != 1 ] && [ -n "${BUILT_BACKEND_IMAGE:-}" ]; then
    restored=$(BACKEND_IMAGE_TAG="$BUILT_BACKEND_IMAGE" bash "$helper" restore "${RUNNING_BACKEND_IMAGE:-}" 2>&1 || true)
    [ -z "$restored" ] || notes+=("$restored")
  fi
  if [ "$started" = 1 ] && ! remove_copy; then
    notes+=("::warning::The rehearsal's copy could not be removed; remove it with: docker rm -fv $isolated; docker volume rm $data_volume")
  fi
  [ -z "$work" ] || rm -rf "$work"
  [ "${#notes[@]}" -eq 0 ] || printf '%s\n' "${notes[@]}" >&2 || true
}
trap cleanup EXIT
# PIPE covers a deploy session that went away while the rehearsal was still writing its log.
trap 'exit 1' HUP INT TERM PIPE

usage='usage: [BUILT_BACKEND_IMAGE=<image> [RUNNING_BACKEND_IMAGE=<image id>]] migration-rehearsal.sh <database container> <dump directory> <dump label> <compose file>...'
container="${1:?$usage}"
dir="${2:?$usage}"
label="${3:?$usage}"
shift 3
[ "$#" -gt 0 ] || { echo "$usage" >&2; exit 2; }
[[ "$label" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "migration-rehearsal.sh: label must be letters, digits, . _ or -" >&2; exit 2; }
compose=(docker compose)
for file in "$@"; do compose+=(-f "$file"); done
scratch=migration_rehearsal
# The extensions both deploys create before migrating (deploy-all.yml and deploy-stage.yml).
extensions=(vector postgis)
roles_sql="SELECT rolname FROM pg_roles WHERE rolname !~ '^pg_'"
# When memory runs short, the kernel prefers to stop these over the live services (score 0): a
# preference in its choice, not a guarantee.
oom=(--oom-score-adj 500)
kept="$dir/migration-rehearsal_$label.log"
record="$dir/rehearsed-backend-image" # read by scripts/rehearsed-backend-image.sh verify
lock="${REHEARSAL_LOCK:-/run/lock/ag-migration-rehearsal.lock}"
lock_wait="${REHEARSAL_LOCK_WAIT:-900}"
[[ "$lock_wait" =~ ^[0-9]+$ ]] || { echo "migration-rehearsal.sh: REHEARSAL_LOCK_WAIT must be a number of seconds" >&2; exit 2; }

fail() {
  echo "::error::Migration rehearsal failed: $1 The live database's data and the running backend are unchanged, so there is nothing to roll back; the deploy stops here." >&2
  exit 1
}
# Appended to a failure when `timeout` ended the step (124), or something killed it (137).
over_limit() {
  case "$1" in
    124) printf ' It ran past its %s limit.' "$2" ;;
    137) printf ' It was killed: it ran past its %s limit, or the server ran short of memory.' "$2" ;;
  esac
}
# Appended to a failure when the copy's own database server was killed (its log names no data).
copy_killed() {
  if [ "$(docker logs "$isolated" 2>&1 | grep -c 'terminated by signal 9' || true)" -gt 0 ]; then
    printf '%s' " The copy's database server was killed, most likely because the server ran short of memory."
  fi
}
# Keeps a failed step's full output beside the dump, off the public log, and says where it is.
# Usage: keep <file> <whose>
keep() {
  if cp "$1" "$kept" 2>/dev/null; then
    printf '%s' "$2 full message is in $kept on the server (it can quote data, so it stays off this log)."
  else
    printf '%s' "$2 full message could not be kept on the server."
  fi
}

umask 077
work=$(mktemp -d)

# Dump names start with a UTC timestamp, so the last match in glob order is the newest.
dumps=("$dir"/*_"$label".sql.gz)
dump="${dumps[${#dumps[@]} - 1]}"
[ -f "$dump" ] || fail "there is no pre-deploy dump named *_$label.sql.gz in $dir."
dump_hash=$(sha256sum -- "$dump") || fail "the pre-deploy dump could not be hashed."
gzip -t "$dump" 2>/dev/null || fail "$dump is not a readable gzip file."
complete=$(gzip -dc "$dump" | tail -n 20 | grep -c '^-- PostgreSQL database dump complete' || true)
[ "$complete" -ge 1 ] || fail "$dump is incomplete."
# A dump of one database never switches databases.
switches=$(gzip -dc "$dump" | grep -cE '^\\(connect|c)([[:space:]]|$)|^CREATE DATABASE' || true)
[ "$switches" -eq 0 ] || fail "$dump switches or creates databases, so it is not restored."

db_user=$(docker exec "$container" sh -c 'printf %s "${POSTGRES_USER:-postgres}"') || fail "the database container $container cannot be reached."
[[ "$db_user" =~ ^[A-Za-z0-9_]+$ ]] || fail "the database user's name is not a plain identifier."
live() { docker exec "$container" sh -c 'psql -X -At -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-postgres}" -c "$1"' sh "$1"; }
db_image=$(docker inspect --format '{{.Image}}' "$container" 2>/dev/null || true)
[ -n "$db_image" ] || fail "the image of $container could not be read."
# The copy goes on a named volume, mounted at the innermost VOLUME the image declares around its
# PGDATA (or at PGDATA itself), so no anonymous volume holds it if something else removes a
# leftover container. Declared volumes come sorted, so a nested one follows the one around it.
pgdata=$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$db_image" 2>/dev/null | sed -n 's/^PGDATA=//p' | head -n 1 || true)
pgdata="${pgdata:-/var/lib/postgresql/data}"
data_dir="$pgdata"
declared=$(docker image inspect --format '{{range $path, $v := .Config.Volumes}}{{println $path}}{{end}}' "$db_image" 2>/dev/null || true)
while IFS= read -r volume_path; do
  [ -n "$volume_path" ] || continue
  case "$pgdata/" in "${volume_path%/}/"*) data_dir="$volume_path" ;; esac
done <<< "$declared"

# One rehearsal at a time on this server, since the copy's names are fixed and a copy left behind is
# removed below. The lock is held until this script has exited, its cleanup included. Its file is
# readable by everyone and opened read-only, so whichever user deploys (root or not) can take it.
command -v flock >/dev/null 2>&1 || fail "flock (util-linux) is not installed, so the rehearsal cannot keep another one on this server from removing its copy."
[ -e "$lock" ] || (umask 022; : >> "$lock") 2>/dev/null || true
exec 9< "$lock" || fail "its lock file $lock could not be created or opened."
flock -w "$lock_wait" 9 || fail "another migration rehearsal on this server held the lock ($lock) for more than $lock_wait seconds."
rm -f -- "$record" || fail "the record of the last pass, $record, could not be cleared."

# A copy left by an interrupted rehearsal goes first, so it is not counted as used space.
remove_copy || fail "a copy left by an earlier rehearsal could not be removed, or Docker could not confirm that it is gone (docker rm -fv $isolated; docker volume rm $data_volume)."

# The copy, its write-ahead log (capped at 256 MB below) and headroom go on the disk of Docker's volumes.
need_kb=$(live 'SELECT pg_database_size(current_database()) / 1024' || true)
docker_root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)
docker_root="${docker_root:-/var/lib/docker}"
free_kb=$(df -Pk "$docker_root" 2>/dev/null | awk 'NR == 2 { print $4 }' || true)
[[ "$need_kb" =~ ^[0-9]+$ && "$free_kb" =~ ^[0-9]+$ ]] || fail "the database's size and the free disk space could not be measured."
want_kb=$(( need_kb * 3 / 2 + 768 * 1024 ))
[ "$free_kb" -gt "$want_kb" ] || fail "a copy of the database needs about $(( want_kb / 1024 )) MB of free disk space under $docker_root, and $(( free_kb / 1024 )) MB is free."

# The image compose would start for the backend, read from compose's own rendering of the service.
image=$("${compose[@]}" config backend 2>"$work/compose.err" | awk '
  /^[^[:space:]#]/ { in_services = ($0 ~ /^services:/); next }
  in_services && /^  [^[:space:]#][^:]*:[[:space:]]*$/ { service = $1; sub(/:$/, "", service); next }
  in_services && service == "backend" && /^    image:/ { sub(/^    image:[[:space:]]*/, ""); gsub(/"/, ""); print; exit }
' || true)
if [ -z "$image" ]; then
  head -c 2000 "$work/compose.err" >&2
  fail "the backend image could not be read from the compose files (compose's message, if it gave one, is above)."
fi
image_id=$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null || true)
[ -n "$image_id" ] || fail "the backend image $image is not built."
if [ -n "${BUILT_BACKEND_IMAGE:-}" ]; then
  built_id=$(docker image inspect --format '{{.Id}}' "$BUILT_BACKEND_IMAGE" 2>/dev/null || true)
  [ -n "$built_id" ] || fail "the image this deploy built, $BUILT_BACKEND_IMAGE, is not there."
  [ "$image_id" = "$built_id" ] || fail "compose would start the backend from $image, not from $BUILT_BACKEND_IMAGE, which this deploy built: a BACKEND_IMAGE_ID line in .env (left by a failed cutover, or set after a restore) pins another image. Remove that line from .env and deploy again."
fi
# From here the image is named by its ID, so a tag moved meanwhile changes nothing in the rehearsal.
docker run --rm --network none --entrypoint "" "$image_id" sh -c 'test -x /usr/bin/tini && test -x node_modules/.bin/prisma && test -f dist/scripts/checkSchemaReadiness.js' \
  || fail "$image has no tini, Prisma command or start-up schema check, so it is not a backend image this rehearsal can run."
echo "Rehearsing the migrations with backend image $image ($image_id, built $(docker image inspect --format '{{.Created}}' "$image_id" | cut -c1-19)) on a copy of the live database, in a database container of its own."

started=1
# The restore rebuilds every index, the HNSW indexes on the embeddings included: room for their
# build graph in memory, and shared memory for their parallel builds (Docker gives 64 MB).
docker run -d --name "$isolated" --network none "${oom[@]}" --shm-size 1g -v "$data_volume:$data_dir" \
  -e POSTGRES_USER="$db_user" -e POSTGRES_DB=postgres -e POSTGRES_HOST_AUTH_METHOD=trust "$db_image" \
  -c fsync=off -c full_page_writes=off -c synchronous_commit=off -c wal_level=minimal -c max_wal_senders=0 -c max_wal_size=256MB \
  -c maintenance_work_mem=512MB >/dev/null \
  || fail "a database container for the copy could not be started from the live database's image."
ready=0
for _ in $(seq 1 90); do
  # The image's entrypoint first starts a socket-only server to initialise; TCP readiness means the final one.
  if docker exec "$isolated" pg_isready -q -h 127.0.0.1 -U "$db_user" >/dev/null 2>&1; then ready=1; break; fi
  [ "$(docker container inspect --format '{{.State.Running}}' "$isolated" 2>/dev/null || true)" = true ] || break
  sleep 2
done
if [ "$ready" != 1 ]; then
  docker logs --tail 20 "$isolated" 2>&1 | tail -n 20 >&2 || true # a new, empty cluster's start-up: no data
  fail "the database container for the copy did not become ready (its last log lines are above)."
fi
copy() { docker exec -i "$isolated" psql -X -q -U "$db_user" "$@"; }

# Grants in the dump can name any live role, so the roles come first (without passwords; the
# database user exists already, so its CREATE ROLE fails harmlessly).
live_roles=$(live "$roles_sql") || fail "the live database's roles could not be read."
docker exec "$container" sh -c 'pg_dumpall --roles-only --no-role-passwords -U "${POSTGRES_USER:-postgres}"' > "$work/roles.sql" 2>/dev/null \
  || fail "the live database's roles could not be read."
copy -d postgres -f - < "$work/roles.sql" > "$work/roles.log" 2>&1 || true
copied_roles=$(copy -At -v ON_ERROR_STOP=1 -d postgres -c "$roles_sql") || fail "the copy's roles could not be listed."
missing_roles=$(LC_ALL=C comm -23 <(printf '%s\n' "$live_roles" | LC_ALL=C sort) <(printf '%s\n' "$copied_roles" | LC_ALL=C sort))
[ -z "$missing_roles" ] || fail "not every live role could be created beside the copy."
copy -v ON_ERROR_STOP=1 -d postgres -c "CREATE DATABASE $scratch TEMPLATE template0" >/dev/null || fail "the copy's database could not be created."

echo "Restoring $(basename "$dump") into the copy..."
status=0
gzip -dc "$dump" | timeout -k 30 3600 docker exec -i "$isolated" psql -X -q -v ON_ERROR_STOP=1 --single-transaction -U "$db_user" -d "$scratch" -f - > "$work/restore.log" 2>&1 || status=$?
if [ "$status" -ne 0 ]; then
  line=$(grep -m1 -oE '^psql:[^:]*:[0-9]+:' "$work/restore.log" | grep -oE '[0-9]+:$' | tr -d ':' || true)
  fail "the pre-deploy dump could not be restored into the copy${line:+ (psql stopped at line $line of the dump; its message can quote data, so it stays off this log)}.$(over_limit "$status" 60-minute)$(copy_killed)"
fi
for extension in "${extensions[@]}"; do
  copy -v ON_ERROR_STOP=1 -d "$scratch" -c "CREATE EXTENSION IF NOT EXISTS $extension" >/dev/null 2>&1 \
    || echo "::warning::The $extension extension could not be created on the copy; the deploy's own pre-create only warns too, so the migrations show whether it matters." >&2
done

backend=(docker run --rm --name "$isolated_backend" --network "container:$isolated" "${oom[@]}" --entrypoint /usr/bin/tini
  -e CHECKPOINT_DISABLE=1 -e "DATABASE_URL=postgresql://$db_user@127.0.0.1:5432/$scratch?schema=public" "$image_id" --)
echo "Applying the new migrations to the copy..."
status=0
timeout -k 30 1800 "${backend[@]}" ./node_modules/.bin/prisma migrate deploy > "$work/migrate.log" 2>&1 || status=$?
if [ "$status" -eq 0 ]; then
  cat "$work/migrate.log"
else
  # Prisma's own lines that name the error and the migration; the database's error text, which can
  # quote data, is not among them.
  summary=$(grep -E '^(Error: P[0-9]+|Migration name:|Database error code:|The `[^`]+` migration started at )' "$work/migrate.log" | head -n 6 || true)
  above=""
  if [ -n "$summary" ]; then
    printf '%s\n' "$summary" >&2
    above=" (Prisma's error code and the migration are above)"
  fi
  fail "the new migrations failed on a copy of the live database$above.$(over_limit "$status" 30-minute)$(copy_killed) $(keep "$work/migrate.log" "Prisma's")"
fi
echo "Running the new backend's start-up schema check on the migrated copy..."
status=0
timeout -k 30 300 "${backend[@]}" node dist/scripts/checkSchemaReadiness.js > "$work/readiness.log" 2>&1 || status=$?
if [ "$status" -ne 0 ]; then
  # The check's own reasons (src/services/db/schema.ts) name tables and routines, never data; its
  # logger prints each one several times.
  reason=$(grep -oE 'Required migration-owned tables missing: [A-Za-z0-9_, ]+|Migration-owned [a-z ]+ missing|Database schema readiness check returned no result' "$work/readiness.log" | awk '!seen[$0]++' | head -n 3 || true)
  [ -z "$reason" ] || printf '%s\n' "$reason" >&2
  fail "the new backend would refuse to start on the migrated database${reason:+ (the reason is above)}.$(over_limit "$status" 5-minute)$(copy_killed) $(keep "$work/readiness.log" "The check's")"
fi
cat "$work/readiness.log"

# The copy goes before the pass is declared (an interrupted removal is retried on exit); only then is
# the rehearsed image recorded.
remove_copy || fail "the rehearsal's copy could not be removed, or Docker could not confirm that it is gone; remove what is left with: docker rm -fv $isolated; docker volume rm $data_volume"
started=0
[ "$(sha256sum -- "$dump")" = "$dump_hash" ] || fail "the pre-deploy dump changed during rehearsal."
# Record the exact restored backup separately from the image receipt. No data rows
# or credentials are logged; the sidecar remains with the protected backup.
printf '%s\n' "$dump_hash" > "$work/dump.sha256" || fail "the backup digest could not be written."
mv -f -- "$work/dump.sha256" "$dump.sha256" || fail "the backup digest could not be recorded."
printf '%s\n' "$image_id" > "$record" || fail "the rehearsed image could not be recorded in $record."
passed=1
echo "Migration rehearsal passed: the new migrations apply to a copy of the live database and the new backend's start-up check passes on it."
