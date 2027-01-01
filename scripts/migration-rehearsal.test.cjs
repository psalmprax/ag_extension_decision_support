'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const script = path.join(__dirname, 'migration-rehearsal.sh');
const label = 'before-abc1234';
const live = 'ag-dashboard-db';
const isolated = 'ag-migration-rehearsal-db';
const volume = 'ag-migration-rehearsal-data';
const secret = 'farmer-secret@example.com';

// A fake docker. `exec` runs the in-container command locally with a fake psql, pg_dumpall and
// pg_isready, which log which container they ran in; the live container answers only reads. The
// rehearsal's own database container "runs" while $FAKE_STATE/running exists, and its named volume
// exists while $FAKE_STATE/volume does. `run`, `ps`, `compose`, `image`, `inspect`, `info` and
// `volume` answer as Docker would; with FAKE_DAEMON_HICCUP set, listing containers and volumes fails
// once the start-up check has run. Every call is appended to $FAKE_LOG.
const fakeDocker = `#!/usr/bin/env bash
case "$1" in
  exec)
    shift; [ "$1" = -i ] && shift; container="$1"; shift
    echo "exec $container $1" >> "$FAKE_LOG"
    [ "$container" = ${live} ] || [ -f "$FAKE_STATE/running" ] || exit 1
    FAKE_CONTAINER="$container" POSTGRES_USER=appuser POSTGRES_DB=ag_extension PATH="$FAKE_BIN:$PATH" "$@" ;;
  run)
    shift; echo "run $*" >> "$FAKE_LOG"
    case "$*" in
      "-d --name ${isolated} "*)
        [ "\${FAKE_FAIL:-}" = start ] && exit 125
        touch "$FAKE_STATE/volume"
        [ "\${FAKE_FAIL:-}" = exits ] || touch "$FAKE_STATE/running"
        echo 0123456789ab ;;
      *"test -x /usr/bin/tini"*) [ -z "\${FAKE_IMAGE_INCOMPLETE:-}" ] ;;
      *"prisma migrate deploy"*)
        case "\${FAKE_FAIL:-}" in
          migrate)
            printf '%s\\n' 'Error: P3018' '' 'A migration failed to apply.' '' 'Migration name: 20270106100000_reconcile' '' \\
              'Database error code: 23505' '' 'Database error:' 'ERROR: could not create unique index "farmers_email_key"' \\
              'DETAIL: Key (email)=(${secret}) is duplicated.'
            exit 1 ;;
          blocked)
            printf '%s\\n' 'Error: P3009' '' 'migrate found failed migrations in the target database, new migrations will not be applied.' \\
              'The \`20270106100000_reconcile\` migration started at 2026-12-15 07:13:17 UTC failed'
            exit 1 ;;
          killed) echo 'Killed'; exit 137 ;;
          slow) exit 124 ;;
        esac
        echo "The following migration(s) have been applied: 20270106100000_reconcile" ;;
      *"node dist/scripts/checkSchemaReadiness.js"*)
        case "\${FAKE_FAIL:-}" in
          readiness)
            # As the backend's logger prints it: the reason inside the error's metadata, several times.
            printf '%s\\n' "2026-12-18 06:00:00 error: The schema readiness check failed {" \\
              "  error: 'Required migration-owned tables missing: shared_answer_retention_state'," \\
              "  [Symbol(message)]: '{\\"error\\":\\"Required migration-owned tables missing: shared_answer_retention_state\\",\\"level\\":\\"error\\"}'" '}' >&2
            exit 1 ;;
          readiness-data)
            echo "2026-12-18 06:00:00 error: The schema readiness check failed { error: 'invalid input syntax: \\"${secret}\\"' }" >&2
            exit 1 ;;
        esac
        touch "$FAKE_STATE/checked"
        echo "2026-12-18 06:00:00 info: Migration-owned database schema readiness verified" ;;
      *) echo "unexpected docker run" >&2; exit 99 ;;
    esac ;;
  rm)
    echo "rm \${*:2}" >> "$FAKE_LOG"
    case " $* " in *" ${isolated} "*)
      touch "$FAKE_STATE/removing"
      [ -z "\${FAKE_SLOW_RM:-}" ] || sleep 1
      [ -z "\${FAKE_RM_FAIL:-}" ] || exit 1
      [ -n "\${FAKE_RM_LIES:-}" ] || rm -f "$FAKE_STATE/running" ;;
    esac ;;
  ps)
    echo "ps \${*:2}" >> "$FAKE_LOG"
    [ "$*" = 'ps -aq --filter name=^/${isolated}$' ] || { echo "unexpected docker $*" >&2; exit 98; }
    [ -z "\${FAKE_DAEMON_HICCUP:-}" ] || [ ! -f "$FAKE_STATE/checked" ] || exit 1
    [ ! -f "$FAKE_STATE/running" ] || echo 0123456789ab ;;
  container)
    echo "container \${*:2}" >> "$FAKE_LOG"
    [ -f "$FAKE_STATE/running" ] || exit 1
    case "$*" in *State.Running*) echo true ;; esac ;;
  volume)
    echo "volume \${*:2}" >> "$FAKE_LOG"
    if [ "$2" = ls ]; then
      [ "$*" = 'volume ls -q --filter name=^${volume}$' ] || { echo "unexpected docker $*" >&2; exit 98; }
      [ -z "\${FAKE_DAEMON_HICCUP:-}" ] || [ ! -f "$FAKE_STATE/checked" ] || exit 1
      [ ! -f "$FAKE_STATE/volume" ] || echo ${volume}
      exit 0
    fi
    [ -f "$FAKE_STATE/volume" ] || exit 1
    [ "$2" != rm ] || rm -f "$FAKE_STATE/volume" ;;
  logs)
    echo "database system is ready to accept connections"
    if [ "\${FAKE_FAIL:-}" = restore-oom ] || [ -n "\${FAKE_OOM_LOG:-}" ]; then
      echo "LOG:  server process (PID 77) was terminated by signal 9: Killed"
      echo "DETAIL:  Failed process was running: INSERT INTO farmers VALUES ('${secret}')"
    fi ;;
  tag) echo "tag \${*:2}" >> "$FAKE_LOG"; [ -z "\${FAKE_TAG_FAIL:-}" ] ;;
  inspect) echo "inspect \${*:2}" >> "$FAKE_LOG"; echo sha256:dbimage ;;
  info) echo /var/lib/docker ;;
  compose)
    echo "compose \${*:2}" >> "$FAKE_LOG"
    printf '%s\\n' 'name: ag-extension-dashboard' 'services:' '  app-db:' '    image: postgis/postgis:15-3.4' \\
      '  backend:' '    build:' '      context: src/backend' "    image: \${FAKE_COMPOSE_IMAGE:-ag-extension-dashboard-backend:latest}" \\
      '  frontend:' '    image: ag-extension-dashboard-frontend:latest' 'networks:' '  ag-network:' '    external: true' ;;
  image)
    echo "image \${*:2}" >> "$FAKE_LOG"
    case "$*" in
      *Config.Env*) printf '%s\\n' PATH=/usr/local/bin "PGDATA=\${FAKE_PGDATA:-/var/lib/postgresql/data}"; exit 0 ;;
      *Config.Volumes*) printf '%b\\n' "\${FAKE_VOLUMES:-/var/lib/postgresql/data}"; exit 0 ;;
    esac
    [ -z "\${FAKE_NO_IMAGE:-}" ] || exit 1
    case "$*" in
      *Created*) echo 2026-12-16T03:00:00.000000000Z ;;
      *sha256:old*) echo sha256:old ;;
      *) echo sha256:new ;;
    esac ;;
  *) echo "unexpected docker $*" >&2; exit 99 ;;
esac
`;
const fakePsql = `#!/usr/bin/env bash
bytes=0
case " $* " in *" -c "*) ;; *) bytes=$(wc -c | tr -d ' ') ;; esac
echo "psql[$FAKE_CONTAINER] $* stdin=$bytes fd0=$(readlink /proc/$$/fd/0 2>/dev/null || echo unknown)" >> "$FAKE_LOG"
if [ "$FAKE_CONTAINER" = ${live} ]; then
  case "$*" in
    *pg_database_size*) echo "\${FAKE_DB_KB:-2048}" ;;
    *"FROM pg_roles"*) printf '%s\\n' appuser reader ;;
    *) echo "a write reached the live database" >&2; exit 1 ;;
  esac
  exit 0
fi
case "$*" in
  *"FROM pg_roles"*) echo appuser; [ ! -f "$FAKE_STATE/roles" ] || echo reader ;;
  *"CREATE DATABASE"*) [ "\${FAKE_FAIL:-}" != create ] || exit 1 ;;
  *"-d postgres -f -"*) [ "\${FAKE_FAIL:-}" = roles ] || touch "$FAKE_STATE/roles" ;;
  *"-d migration_rehearsal -f -"*)
    [ "\${FAKE_FAIL:-}" != restore-slow ] || exit 124
    if [ "\${FAKE_FAIL:-}" = restore-oom ]; then
      echo 'psql:<stdin>:9: server closed the connection unexpectedly' >&2
      exit 2
    fi
    if [ "\${FAKE_FAIL:-}" = restore ]; then
      echo 'psql:<stdin>:42: ERROR:  duplicate key value violates unique constraint "farmers_email_key"' >&2
      echo 'DETAIL:  Key (email)=(${secret}) already exists.' >&2
      exit 3
    fi ;;
esac
`;
const fakePgDumpall = `#!/usr/bin/env bash
echo "pg_dumpall[$FAKE_CONTAINER] $*" >> "$FAKE_LOG"
printf '%s\\n' 'CREATE ROLE appuser;' 'CREATE ROLE reader;'
`;
const fakePgIsready = `#!/usr/bin/env bash
echo "pg_isready[$FAKE_CONTAINER] $*" >> "$FAKE_LOG"
[ -z "\${FAKE_SLOW_READY:-}" ] || { touch "$FAKE_STATE/waiting"; sleep 2; }
`;
const fakeDf = `#!/usr/bin/env bash
echo "df $*" >> "$FAKE_LOG"
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/sda1 100000000 50000000 \${FAKE_FREE_KB:-10000000} 50% /"
`;
const dumpText = 'SET statement_timeout = 0;\nCREATE TABLE farmers (id uuid);\n--\n-- PostgreSQL database dump complete\n--\n';

// Ways to start the rehearsal, given its arguments as "$@". Terminated: the deploy's session or the
// step's time limit ended it while its copy was starting (the fake pg_isready marks that moment,
// however slow the machine). Lock held: another process holds the rehearsal's lock throughout.
// Concurrent: a second rehearsal starts on the same server while the first one's copy is starting;
// in "concurrentFailing" the first one fails and removes its copy slowly, on its way out.
// Terminated during removal: the session or the time limit ends it while it removes its copy.
const waitFor = file => `for _ in $(seq 1 600); do [ -e "${file}" ] && break; sleep 0.05; done`;
const starts = {
    terminate: `bash "$@" & pid=$!; ${waitFor('$FAKE_STATE/waiting')}; kill -TERM "$pid"; wait "$pid"`,
    lockHeld: `( exec 8>>"$REHEARSAL_LOCK"; flock 8; touch "$FAKE_STATE/held"; exec sleep 30 ) & holder=$!; ${waitFor('$FAKE_STATE/held')}
        bash "$@"; status=$?; kill "$holder"; wait "$holder" 2>/dev/null; exit "$status"`,
    concurrent: `FAKE_SLOW_READY=1 bash "$@" > "$FAKE_STATE/first.out" 2>&1 & first=$!; ${waitFor('$FAKE_STATE/waiting')}
        FAKE_SLOW_READY= bash "$@"; status=$?; wait "$first"; echo "$?" > "$FAKE_STATE/first.status"; exit "$status"`,
    terminateDuringRemoval: `FAKE_SLOW_RM=1 bash "$@" & pid=$!; ${waitFor('$FAKE_STATE/removing')}; kill -TERM "$pid"; wait "$pid"`,
    concurrentFailing: `FAKE_SLOW_READY=1 FAKE_FAIL=migrate FAKE_SLOW_RM=1 bash "$@" > "$FAKE_STATE/first.out" 2>&1 & first=$!; ${waitFor('$FAKE_STATE/waiting')}
        FAKE_SLOW_READY= bash "$@"; status=$?; wait "$first"; echo "$?" > "$FAKE_STATE/first.status"; exit "$status"`,
};

function rehearse(env = {}, newestDump = dumpText, { leftover = false, record = null, start = null, lockFile = null, composeFiles = ['docker-compose.yml', 'docker-compose.prod.yml'] } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-'));
    const bin = path.join(dir, 'bin');
    const dumps = path.join(dir, 'dumps');
    const state = path.join(dir, 'state');
    for (const folder of [bin, dumps, state]) fs.mkdirSync(folder);
    for (const [name, body] of [['docker', fakeDocker], ['psql', fakePsql], ['pg_dumpall', fakePgDumpall], ['pg_isready', fakePgIsready], ['df', fakeDf]]) {
        fs.writeFileSync(path.join(bin, name), body, { mode: 0o755 });
    }
    fs.writeFileSync(path.join(dumps, `20261215_010101_${label}.sql.gz`), zlib.gzipSync('older dump\n-- PostgreSQL database dump complete\n'));
    fs.writeFileSync(path.join(dumps, `20261216_030000_${label}.sql.gz`), zlib.gzipSync(newestDump));
    fs.writeFileSync(path.join(dumps, '20261216_040000_before-other.sql.gz'), zlib.gzipSync(dumpText));
    const recordPath = path.join(dumps, 'rehearsed-backend-image');
    if (record !== null) fs.writeFileSync(recordPath, record);
    if (leftover) for (const name of ['running', 'volume']) fs.writeFileSync(path.join(state, name), '');
    if (lockFile !== null) fs.writeFileSync(path.join(dir, 'rehearsal.lock'), '', { mode: lockFile });
    const log = path.join(dir, 'calls.log');
    fs.writeFileSync(log, '');
    const args = [script, live, dumps, label, ...composeFiles];
    const result = spawnSync('bash', start ? ['-c', starts[start], 'deploy', ...args] : args, {
        cwd: dir,
        encoding: 'utf8',
        input: 'echo the rest of the deploy script\n',
        env: {
            ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_BIN: bin, FAKE_STATE: state,
            REHEARSAL_LOCK: path.join(dir, 'rehearsal.lock'), ...env,
        },
    });
    const read = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
    const kept = read(path.join(dumps, `migration-rehearsal_${label}.log`));
    const recorded = read(recordPath);
    const backup = path.join(dumps, `20261216_030000_${label}.sql.gz`);
    const backupHash = createHash('sha256').update(fs.readFileSync(backup)).digest('hex');
    const backupDigest = read(backup + '.sha256');
    const lockPath = path.join(dir, 'rehearsal.lock');
    const lockMode = fs.existsSync(lockPath) ? fs.statSync(lockPath).mode & 0o777 : null;
    const first = { status: Number(read(path.join(state, 'first.status'))), output: read(path.join(state, 'first.out')) };
    const leftBehind = ['running', 'volume'].filter(name => fs.existsSync(path.join(state, name)));
    fs.rmSync(dir, { recursive: true, force: true });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls, kept, recorded, first, leftBehind, lockMode, backupDigest, backupHash };
}
const started = calls => calls.some(call => call.startsWith(`run -d --name ${isolated} `));
// The rehearsal ends by removing its container, then the container's volume.
const removedAtEnd = ({ calls, leftBehind }) => {
    const removals = calls.filter(call => call.startsWith('rm ') || call.startsWith('volume rm '));
    return leftBehind.length === 0 && removals.slice(-2).join('|') === `rm -fv ${isolated}|volume rm ${volume}`;
};

test('rehearses the newest matching dump in a database container of its own, with the backend image, then removes it', () => {
    const result = rehearse({ BUILT_BACKEND_IMAGE: 'ag-extension-dashboard-backend:latest' });
    const { status, stdout, stderr, calls } = result;
    assert.equal(status, 0, stderr);
    assert.match(stdout, /Migration rehearsal passed/);
    assert.match(stdout, /have been applied: 20270106100000_reconcile/);
    // The copy's database container: the live database's image, no network, no password needed, a
    // named volume at the image's data directory, settings Postgres accepts together (wal_level
    // minimal requires max_wal_senders 0), and the kernel's first pick under memory pressure.
    const start = calls.find(call => call.startsWith(`run -d --name ${isolated} `));
    assert.ok(start);
    for (const part of ['--network none', '--oom-score-adj 500', '--shm-size 1g', `-v ${volume}:/var/lib/postgresql/data`, '-e POSTGRES_USER=appuser',
        '-e POSTGRES_HOST_AUTH_METHOD=trust', ' sha256:dbimage ', '-c fsync=off', '-c wal_level=minimal', '-c max_wal_senders=0', '-c max_wal_size=256MB',
        '-c maintenance_work_mem=512MB']) {
        assert.ok(start.includes(part), `the copy's container lacks ${part}`);
    }
    assert.ok(calls.includes('df -Pk /var/lib/docker'), 'free space was not measured where Docker keeps volumes');
    // The roles come from the live database, without passwords, before the restore.
    const roles = calls.findIndex(call => call.startsWith(`pg_dumpall[${live}] --roles-only --no-role-passwords`));
    const restoreIndex = calls.findIndex(call => call.startsWith(`psql[${isolated}]`) && call.includes('-d migration_rehearsal -f -'));
    assert.ok(roles >= 0 && restoreIndex > roles);
    const restore = calls[restoreIndex];
    assert.match(restore, /-v ON_ERROR_STOP=1 --single-transaction/);
    assert.equal(Number(restore.match(/stdin=(\d+)/)[1]), Buffer.byteLength(dumpText), 'restored a different dump');
    assert.ok(calls.some(call => call.startsWith(`psql[${isolated}]`) && call.includes('-d postgres -c CREATE DATABASE migration_rehearsal TEMPLATE template0')));
    for (const extension of ['vector', 'postgis']) {
        const create = calls.findIndex(call => call.includes(`-d migration_rehearsal -c CREATE EXTENSION IF NOT EXISTS ${extension}`));
        assert.ok(create > restoreIndex, `${extension} is not created on the copy before migrating`);
    }
    // The backend steps: the compose image, by its ID (so a tag moved meanwhile changes nothing), in
    // the copy's network namespace, against the copy only.
    const runs = calls.filter(call => call.startsWith('run --rm --name ag-migration-rehearsal-backend '));
    const migrate = runs.find(run => run.includes('-- ./node_modules/.bin/prisma migrate deploy'));
    const readiness = runs.find(run => run.includes('-- node dist/scripts/checkSchemaReadiness.js'));
    for (const run of [migrate, readiness]) {
        assert.ok(run);
        assert.match(run, new RegExp(`--network container:${isolated} --oom-score-adj 500 --entrypoint /usr/bin/tini `));
        assert.match(run, /DATABASE_URL=postgresql:\/\/appuser@127\.0\.0\.1:5432\/migration_rehearsal\?schema=public sha256:new --/);
    }
    assert.ok(calls.includes('run --rm --network none --entrypoint  sha256:new sh -c test -x /usr/bin/tini && test -x node_modules/.bin/prisma && test -f dist/scripts/checkSchemaReadiness.js'));
    assert.ok(calls.indexOf(migrate) < calls.indexOf(readiness));
    assert.match(stdout, /Migration-owned database schema readiness verified/);
    // The image that passed is recorded for the cutover's check, once its copy is gone.
    assert.equal(result.recorded, 'sha256:new\n');
    assert.equal(result.backupDigest?.split(' ')[0], result.backupHash);
    // The live database is only read: its size and its roles.
    for (const call of calls.filter(call => call.startsWith(`psql[${live}]`))) assert.match(call, /pg_database_size|FROM pg_roles/);
    // Nothing read the caller's input (a deploy script can be fed to its shell that way).
    if (fs.existsSync('/proc/self/fd/0')) {
        for (const call of calls.filter(call => call.startsWith('psql[') && call.includes(' -c '))) assert.match(call, / fd0=\/dev\/null$/);
    }
    assert.ok(removedAtEnd(result), 'the copy\'s container or volume was left behind');
});

test('stops the deploy, keeps the data off the log and removes the copy when the migrations fail on it', () => {
    const result = rehearse({ FAKE_FAIL: 'migrate' });
    const { status, stderr, stdout, calls, kept } = result;
    assert.equal(status, 1);
    assert.match(stderr, /Migration rehearsal failed: the new migrations failed on a copy of the live database/);
    assert.match(stderr, /Error: P3018/);
    assert.match(stderr, /Migration name: 20270106100000_reconcile/);
    assert.match(stderr, /Database error code: 23505/);
    assert.match(stderr, /The live database's data and the running backend are unchanged, so there is nothing to roll back/);
    assert.ok(!`${stdout}${stderr}`.includes(secret), 'data from the database reached the public log');
    assert.match(stderr, /Prisma's error code and the migration are above/);
    assert.match(stderr, new RegExp(`full message is in \\S+/migration-rehearsal_${label}\\.log on the server`));
    assert.ok(kept && kept.includes(secret), 'Prisma\'s full message was not kept on the server');
    assert.ok(!calls.some(call => call.includes('node dist/scripts/checkSchemaReadiness.js')));
    assert.ok(removedAtEnd(result));
    assert.equal(result.recorded, null, 'a failed rehearsal recorded an image');
    // A pass recorded by an earlier rehearsal does not outlive a failed one.
    assert.equal(rehearse({ FAKE_FAIL: 'migrate' }, dumpText, { record: 'sha256:earlier\n' }).recorded, null);
});

test('names the failed migration that blocks the others, says when a step was stopped, and claims nothing it did not print', () => {
    const blocked = rehearse({ FAKE_FAIL: 'blocked' });
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /Error: P3009/);
    assert.match(blocked.stderr, /The `20270106100000_reconcile` migration started at 2026-12-15 07:13:17 UTC failed/);
    const killed = rehearse({ FAKE_FAIL: 'killed' });
    assert.equal(killed.status, 1);
    assert.match(killed.stderr, /the new migrations failed on a copy of the live database\. It was killed: it ran past its 30-minute limit, or the server ran short of memory\. Prisma's full message is in/);
    assert.ok(!/are above/.test(killed.stderr));
    assert.equal(killed.kept, 'Killed\n');
    const slow = rehearse({ FAKE_FAIL: 'slow' });
    assert.equal(slow.status, 1);
    assert.match(slow.stderr, /It ran past its 30-minute limit\./);
    assert.ok(removedAtEnd(slow));
    // The restore rebuilds every index, so it has longer than the migrations.
    const slowRestore = rehearse({ FAKE_FAIL: 'restore-slow' });
    assert.match(slowRestore.stderr, /could not be restored into the copy\. It ran past its 60-minute limit\./);
});

test('points the backend\'s tag back at the running image when it stops a deploy, and only then', () => {
    const images = { BUILT_BACKEND_IMAGE: 'ag-extension-dashboard-backend:latest', RUNNING_BACKEND_IMAGE: 'sha256:running' };
    const failed = rehearse({ ...images, FAKE_FAIL: 'migrate' });
    assert.equal(failed.status, 1);
    assert.ok(failed.calls.includes('tag sha256:running ag-extension-dashboard-backend:latest'));
    const refused = rehearse({ ...images, FAKE_FREE_KB: '1' });
    assert.equal(refused.status, 1);
    assert.ok(refused.calls.includes('tag sha256:running ag-extension-dashboard-backend:latest'), 'a refusal before the copy left the failed image tagged');
    const passed = rehearse(images);
    assert.equal(passed.status, 0, passed.stderr);
    assert.ok(!passed.calls.some(call => call.startsWith('tag ')));
    // A fresh install, or a backend that was not running, leaves no running image: production
    // then passes an empty ID, and the rehearsal warns instead of tagging.
    const unknown = rehearse({ BUILT_BACKEND_IMAGE: images.BUILT_BACKEND_IMAGE, RUNNING_BACKEND_IMAGE: '', FAKE_FAIL: 'migrate' });
    assert.equal(unknown.status, 1);
    assert.ok(!unknown.calls.some(call => call.startsWith('tag ')), 'tagged without knowing the running image');
    assert.match(failed.stderr, /ag-extension-dashboard-backend:latest points at the backend image from before this deploy again/);
    assert.match(unknown.stderr, /::warning::No backend was running when this deploy began, so ag-extension-dashboard-backend:latest may point at an image that was not rehearsed; do not run docker compose up for the backend until a deploy passes\./);
    const stuck = rehearse({ ...images, FAKE_TAG_FAIL: '1', FAKE_FAIL: 'migrate' });
    assert.match(stuck.stderr, /::warning::ag-extension-dashboard-backend:latest could not be pointed back at the backend image from before this deploy \(sha256:running\), so it may point at an image that was not rehearsed/);
    assert.equal(stuck.status, 1);
    // Even a call the rehearsal refuses outright moves the tag back.
    const misused = rehearse(images, dumpText, { composeFiles: [] });
    assert.equal(misused.status, 2);
    assert.ok(misused.calls.includes('tag sha256:running ag-extension-dashboard-backend:latest'));
    // Ended by a signal (the session went away, or the step's time limit): the tag still moves back.
    const ended = rehearse({ ...images, FAKE_SLOW_READY: '1' }, dumpText, { start: 'terminate' });
    assert.equal(ended.status, 1);
    assert.ok(ended.calls.includes('tag sha256:running ag-extension-dashboard-backend:latest'), 'a terminated rehearsal left the image that was never rehearsed tagged');
    assert.ok(removedAtEnd(ended));
});

test('blames memory, not the dump, when the copy\'s own server is killed during the restore', () => {
    const result = rehearse({ FAKE_FAIL: 'restore-oom' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /could not be restored into the copy \(psql stopped at line 9 of the dump; [^)]*\)\. The copy's database server was killed, most likely because the server ran short of memory\./);
    assert.ok(removedAtEnd(result));
    assert.ok(!/server was killed/.test(rehearse({ FAKE_FAIL: 'restore' }).stderr));
    assert.ok(!`${result.stdout}${result.stderr}`.includes(secret), 'the copy\'s log reached the public log');
    const check = rehearse({ FAKE_FAIL: 'readiness', FAKE_OOM_LOG: '1' });
    assert.match(check.stderr, /the new backend would refuse to start on the migrated database \(the reason is above\)\. The copy's database server was killed/);
    assert.ok(!`${check.stdout}${check.stderr}`.includes(secret), 'the copy\'s log reached the public log');
});

test('puts the copy on the image\'s volume around its PGDATA, whatever other volumes the image declares', () => {
    for (const [pgdata, volumes, mount] of [
        ['/var/lib/postgresql/18/docker', '/backups\\n/var/lib/postgresql', '/var/lib/postgresql'],
        ['/var/lib/postgresql/data', '/var/lib/postgresql\\n/var/lib/postgresql/data', '/var/lib/postgresql/data'],
        ['/srv/pgdata', '/backups', '/srv/pgdata'],
    ]) {
        const { status, stderr, calls } = rehearse({ FAKE_PGDATA: pgdata, FAKE_VOLUMES: volumes });
        assert.equal(status, 0, stderr);
        const start = calls.find(call => call.startsWith(`run -d --name ${isolated} `));
        assert.ok(start.includes(` -v ${volume}:${mount} `), `PGDATA ${pgdata} with volumes ${volumes}: ${start}`);
    }
});

test('stops the deploy when the new backend would refuse to start on the migrated copy, printing only the check\'s own reason', () => {
    const result = rehearse({ FAKE_FAIL: 'readiness' });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.match(/^Required migration-owned tables missing: shared_answer_retention_state$/gm)?.length, 1, result.stderr);
    assert.match(result.stderr, /the new backend would refuse to start on the migrated database \(the reason is above\)\./);
    assert.match(result.stderr, new RegExp(`The check's full message is in \\S+/migration-rehearsal_${label}\\.log on the server`));
    assert.ok(result.kept.includes('The schema readiness check failed'));
    assert.ok(removedAtEnd(result));
    assert.equal(result.recorded, null);
    // Any other failure of the check stays off the public log: it could quote data.
    const other = rehearse({ FAKE_FAIL: 'readiness-data' });
    assert.equal(other.status, 1);
    assert.ok(!`${other.stdout}${other.stderr}`.includes(secret), 'the check\'s output reached the public log');
    assert.ok(!/the reason is above/.test(other.stderr));
    assert.ok(other.kept.includes(secret), 'the check\'s full message was not kept on the server');
});

test('passes only once its copy is gone, and stops the deploy when the copy cannot be removed', () => {
    const images = { BUILT_BACKEND_IMAGE: 'ag-extension-dashboard-backend:latest', RUNNING_BACKEND_IMAGE: 'sha256:running' };
    const passed = rehearse(images);
    const lastRemoval = passed.calls.lastIndexOf(`volume rm ${volume}`);
    assert.ok(lastRemoval > passed.calls.findIndex(call => call.includes('node dist/scripts/checkSchemaReadiness.js')));
    assert.ok(passed.stdout.indexOf('Migration rehearsal passed') > 0);
    const stuck = rehearse({ ...images, FAKE_RM_FAIL: '1' });
    assert.equal(stuck.status, 1);
    assert.match(stuck.stderr, /Migration rehearsal failed: the rehearsal's copy could not be removed, or Docker could not confirm that it is gone; remove what is left with: docker rm -fv ag-migration-rehearsal-db; docker volume rm ag-migration-rehearsal-data/);
    assert.ok(!/Migration rehearsal passed/.test(stuck.stdout));
    assert.equal(stuck.recorded, null, 'a rehearsal that left its copy recorded a pass');
    assert.ok(stuck.calls.includes('tag sha256:running ag-extension-dashboard-backend:latest'), 'the tag stayed on an image whose rehearsal did not pass');
    // A removal that reports success while the copy is still there counts as a failure too.
    const lies = rehearse({ ...images, FAKE_RM_LIES: '1' });
    assert.equal(lies.status, 1);
    assert.match(lies.stderr, /the rehearsal's copy could not be removed/);
    assert.equal(lies.recorded, null);
});

test('runs one rehearsal at a time on a server, so a second one never removes the first one\'s copy', () => {
    const copies = calls => calls.filter(call => call.startsWith(`run -d --name ${isolated} `) || call === `rm -fv ${isolated}`)
        .map(call => (call.startsWith('run') ? 'start' : 'remove'));
    const both = rehearse({}, dumpText, { start: 'concurrent' });
    assert.equal(both.first.status, 0, both.first.output);
    assert.equal(both.status, 0, both.stderr);
    // Each copy is started and removed before the next one is touched.
    assert.deepEqual(copies(both.calls), ['start', 'remove', 'start', 'remove']);
    // The lock is held until the first one has exited, through its cleanup (here a slow removal
    // after a failure).
    const afterFailure = rehearse({}, dumpText, { start: 'concurrentFailing' });
    assert.equal(afterFailure.first.status, 1, afterFailure.first.output);
    assert.equal(afterFailure.status, 0, afterFailure.stderr);
    assert.deepEqual(copies(afterFailure.calls), ['start', 'remove', 'start', 'remove']);
    // Its file can be opened by any deploy user, whoever made it first: made readable by everyone,
    // and opened read-only, so a file this user cannot write is no obstacle (as a non-root user, as
    // in CI; root may write anywhere).
    assert.equal(both.lockMode, 0o644);
    const readOnly = rehearse({}, dumpText, { lockFile: 0o444 });
    assert.equal(readOnly.status, 0, readOnly.stderr);
});

test('removes its copy on the way out when it is stopped during the copy\'s removal, and never trusts a removal Docker cannot confirm', () => {
    const stopped = rehearse({}, dumpText, { start: 'terminateDuringRemoval' });
    assert.equal(stopped.status, 1);
    assert.deepEqual(stopped.leftBehind, [], 'the copy, with the farmers\' data, was left behind');
    assert.equal(stopped.recorded, null);
    const unsure = rehearse({ FAKE_DAEMON_HICCUP: '1' });
    assert.equal(unsure.status, 1);
    assert.match(unsure.stderr, /the rehearsal's copy could not be removed/);
    assert.equal(unsure.recorded, null);
});

test('stops the deploy, touching nothing another rehearsal owns, when that rehearsal holds the lock too long', () => {
    const images = { BUILT_BACKEND_IMAGE: 'ag-extension-dashboard-backend:latest', RUNNING_BACKEND_IMAGE: 'sha256:running' };
    const blocked = rehearse({ ...images, REHEARSAL_LOCK_WAIT: '1' }, dumpText, { leftover: true, record: 'sha256:other\n', start: 'lockHeld' });
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /Migration rehearsal failed: another migration rehearsal on this server held the lock \(\S+rehearsal\.lock\) for more than 1 seconds\./);
    assert.deepEqual(blocked.leftBehind, ['running', 'volume'], 'removed the copy of the rehearsal holding the lock');
    assert.equal(blocked.recorded, 'sha256:other\n', 'cleared the record of the rehearsal holding the lock');
    assert.ok(!blocked.calls.some(call => call.startsWith('rm ') || call.startsWith('volume rm ')));
    // This deploy's own image is still put back.
    assert.ok(blocked.calls.includes('tag sha256:running ag-extension-dashboard-backend:latest'));
    assert.equal(rehearse({ REHEARSAL_LOCK_WAIT: 'soon' }).status, 2);
});

test('stops the deploy when the dump cannot be restored, naming only its line', () => {
    const result = rehearse({ FAKE_FAIL: 'restore' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /could not be restored into the copy \(psql stopped at line 42 of the dump/);
    assert.ok(!`${result.stdout}${result.stderr}`.includes(secret), 'data from the database reached the public log');
    assert.ok(!result.calls.some(call => call.includes('prisma migrate deploy')));
    assert.ok(removedAtEnd(result));
});

for (const [name, fail, message] of [
    ['not every live role can be created beside the copy', 'roles', /not every live role could be created/],
    ['the copy\'s container stops while starting', 'exits', /did not become ready/],
    ['the copy\'s container cannot start', 'start', /could not be started from the live database's image/],
]) {
    test(`stops the deploy, before restoring, when ${name}`, () => {
        const { status, stderr, calls, leftBehind } = rehearse({ FAKE_FAIL: fail });
        assert.equal(status, 1);
        assert.match(stderr, message);
        assert.ok(!calls.some(call => call.includes('-d migration_rehearsal -f -')));
        assert.deepEqual(leftBehind, []);
    });
}

test('removes a copy left behind by an interrupted rehearsal before measuring the disk and starting its own', () => {
    const { status, stderr, calls } = rehearse({}, dumpText, { leftover: true });
    assert.equal(status, 0, stderr);
    const measured = calls.indexOf('df -Pk /var/lib/docker');
    assert.ok(calls.indexOf(`rm -fv ${isolated}`) < measured);
    assert.ok(calls.indexOf(`volume rm ${volume}`) < measured);
    assert.ok(measured < calls.findIndex(call => call.startsWith(`run -d --name ${isolated} `)));
});

for (const [name, dump, message] of [
    ['switches databases', `\\connect ag_extension\n${dumpText}`, /switches or creates databases/],
    ['creates a database', `CREATE DATABASE ag_extension;\n${dumpText}`, /switches or creates databases/],
    ['is incomplete', 'SET statement_timeout = 0;\nCREATE TABLE farmers (id uuid);\n', /is incomplete/],
]) {
    test(`refuses a dump that ${name}, before starting anything`, () => {
        const { status, stderr, calls } = rehearse({}, dump);
        assert.equal(status, 1);
        assert.match(stderr, message);
        assert.ok(!started(calls));
    });
}

for (const [name, env, message] of [
    ['the backend image is not built', { FAKE_NO_IMAGE: '1' }, /is not built/],
    ['the image is not a backend image the rehearsal can run', { FAKE_IMAGE_INCOMPLETE: '1' }, /not a backend image this rehearsal can run/],
    ['a BACKEND_IMAGE_ID in .env would start another image than the one just built',
        { FAKE_COMPOSE_IMAGE: 'sha256:old', BUILT_BACKEND_IMAGE: 'ag-extension-dashboard-backend:latest' },
        /a BACKEND_IMAGE_ID line in \.env \(left by a failed cutover, or set after a restore\) pins another image\. Remove that line from \.env and deploy again\./],
]) {
    test(`stops the deploy, before starting anything, when ${name}`, () => {
        const { status, stderr, calls } = rehearse(env);
        assert.equal(status, 1);
        assert.match(stderr, message);
        assert.ok(!started(calls));
    });
}

test('needs room for the copy, its write-ahead log and headroom: 1.5 times the database plus 768 MB', () => {
    const databaseKb = 1024 * 1024;
    const neededKb = databaseKb * 1.5 + 768 * 1024;
    const short = rehearse({ FAKE_DB_KB: String(databaseKb), FAKE_FREE_KB: String(neededKb) });
    assert.equal(short.status, 1);
    assert.match(short.stderr, /needs about 2304 MB of free disk space under \/var\/lib\/docker, and 2304 MB is free/);
    assert.ok(!started(short.calls));
    const enough = rehearse({ FAKE_DB_KB: String(databaseKb), FAKE_FREE_KB: String(neededKb + 1) });
    assert.equal(enough.status, 0, enough.stderr);
});

test('both deploys rehearse after their dump and before the database password or any running service changes, and start only the image that passed', () => {
    // Each marker must come after the one before it; `ends` holds where each one ends.
    let ends = [];
    const inOrder = (text, markers) => {
        let from = 0;
        ends = [];
        return markers.map(marker => {
            const index = text.indexOf(marker, from);
            assert.ok(index >= 0, `missing, or out of order: ${marker}`);
            from = index + marker.length;
            ends.push(from);
            return index;
        });
    };
    // The commands (not comments) on the lines after the end of one marker and before another starts.
    const codeBetween = (text, end, to) => text.slice(text.indexOf('\n', end - 1) + 1, text.lastIndexOf('\n', to)).split('\n')
        .map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    const count = (text, marker) => text.split(marker).length - 1;
    const verify = dir => `bash ../scripts/rehearsed-backend-image.sh verify "\${HOME:?}/backups/${dir}" || exit 1\n`;
    const clearTraps = 'trap - EXIT HUP INT TERM';
    const production = fs.readFileSync(path.join(root, '.github/workflows/deploy-all.yml'), 'utf8');
    const job = production.slice(production.indexOf('\n  deploy-production:'));
    const [start, bakeAt, , rehearsalAt, earlyCheck, agents, password, lateCheck, uploadsSave, cutover, migrateCheck] = inOrder(job, [
        'BACKEND_AT_START=$(docker inspect -f \'{{.Image}}\' ag-dashboard-backend 2>/dev/null || true)\n',
        'docker buildx bake --allow=fs="${HOME:?}" --load -f docker-bake.hcl backend frontend',
        'bash ../scripts/pre-deploy-dump.sh ag-dashboard-db "${HOME:?}/backups/pre-deploy" "before-$(git rev-parse --short HEAD)"',
        'BUILT_BACKEND_IMAGE=ag-extension-dashboard-backend:latest RUNNING_BACKEND_IMAGE="$BACKEND_AT_START" \\\n              bash ../scripts/migration-rehearsal.sh ag-dashboard-db "${HOME:?}/backups/pre-deploy" "before-$(git rev-parse --short HEAD)" \\\n              docker-compose.yml docker-compose.prod.yml docker-compose.agents.yml || exit 1\n',
        verify('pre-deploy'),
        'docker rm -f ag-discovery-scraper ag-agent-zero ag-crew-ai',
        'ALTER ROLE CURRENT_USER WITH PASSWORD',
        verify('pre-deploy'),
        `bash ../scripts/preserve-uploads.sh save\n            ${clearTraps}`,
        '--force-recreate --remove-orphans --no-build backend frontend agent-zero crew-ai discovery-scraper',
        // The migrate step's own run of the backend image checks it again.
        `bash ../scripts/rehearsed-backend-image.sh verify --repair "\${HOME:?}/backups/pre-deploy" || exit 1\n            echo "Running database migrations..."\n            docker compose $COMPOSE_FILES run --rm -e SKIP_MIGRATIONS=true backend`,
    ]);
    const productionEnds = ends;
    assert.equal(count(job, verify('pre-deploy')), 3);
    const retry = job.slice(cutover, migrateCheck);
    const retryGuard = retry.indexOf(verify('pre-deploy'));
    const retryUp = retry.indexOf('--force-recreate --remove-orphans --no-build backend frontend agent-zero crew-ai discovery-scraper', 1);
    assert.ok(retryGuard >= 0 && retryGuard < retryUp, 'the retry must check the rehearsed tag before starting the backend');
    assert.doesNotMatch(retry, /docker rm -f ag-dashboard-db|up -d --build app-db redis/);
    assert.equal(count(job, 'verify --repair'), 1);
    assert.ok(!/\n {6}- name:/.test(job.slice(start, cutover)), 'the rehearsal, the checks and the cutover are not one step');
    assert.ok(/\n {6}- name:/.test(job.slice(cutover, migrateCheck)));
    // The first check follows the rehearsal at once, before anything live changes; the traps that put
    // the tag back stay set through the last check, and nothing but the uploads' copy comes between it
    // and the cutover, which starts on the same line as the proxy.
    assert.deepEqual(codeBetween(job, productionEnds[3], earlyCheck), []);
    assert.equal(count(job.slice(start, cutover), clearTraps), 1);
    assert.deepEqual(codeBetween(job, productionEnds[7], uploadsSave), []);
    assert.deepEqual(codeBetween(job, productionEnds[8], cutover), []);
    assert.match(job.slice(job.lastIndexOf('\n', cutover), cutover).trim(), /^if ! docker compose [^;]* up -d --no-build traefik \|\| ! docker compose [^;]* up -d$/);
    assert.ok(earlyCheck < agents && lateCheck > password);
    // From the start of the build step, a stop puts the backend's tag back on the running image.
    const stepStart = job.lastIndexOf('script: |', start);
    const tagBack = '\n            trap \'bash ../scripts/rehearsed-backend-image.sh restore "$BACKEND_AT_START" || true\' EXIT\n';
    assert.ok(job.indexOf(tagBack, stepStart) > start && job.indexOf(tagBack, stepStart) < bakeAt, 'the tag is not guarded from the start of the build step');
    // Between the build and the rehearsal, only containers that are not running are removed.
    const removals = job.slice(bakeAt, rehearsalAt).split('\n')
        .filter(line => /docker (rm|stop|kill|restart)\b|compose\b.*\b(up|down|stop|restart)\b/.test(line) && !line.trim().startsWith('#'));
    assert.deepEqual(removals.map(line => line.trim()), ['docker rm -f "$c" 2>/dev/null || true']);
    assert.match(job.slice(bakeAt, rehearsalAt), /if \[ "\$\(docker inspect -f '\{\{\.State\.Status\}\}' "\$c" 2>\/dev\/null\)" != "running" \]; then\n\s+docker rm -f "\$c"/);
    const bake = fs.readFileSync(path.join(root, 'ag-extension-dashboard/docker-bake.hcl'), 'utf8');
    assert.match(bake, /target "backend" \{[^}]*tags\s*=\s*\["ag-extension-dashboard-backend:latest"\]/);
    const stage = fs.readFileSync(path.join(root, '.github/workflows/deploy-stage.yml'), 'utf8');
    const stageOrder = inOrder(stage, [
        'bash ../scripts/pre-deploy-dump.sh ag-dashboard-db "${HOME:?}/backups/stage-pre-deploy" "before-$(git rev-parse --short HEAD)"',
        'RUNNING_BACKEND_IMAGE=$(docker inspect -f \'{{.Image}}\' ag-dashboard-backend 2>/dev/null || true)\n',
        'trap \'bash ../scripts/rehearsed-backend-image.sh restore "$RUNNING_BACKEND_IMAGE" || true\' EXIT\n',
        'docker compose -f docker-compose.yml -f docker-compose.staging.yml build backend frontend\n',
        'BUILT_BACKEND_IMAGE=ag-extension-dashboard-backend:latest RUNNING_BACKEND_IMAGE="$RUNNING_BACKEND_IMAGE" \\\n              bash ../scripts/migration-rehearsal.sh ag-dashboard-db "${HOME:?}/backups/stage-pre-deploy" "before-$(git rev-parse --short HEAD)" \\\n              docker-compose.yml docker-compose.staging.yml || exit 1\n',
        verify('stage-pre-deploy'),
        `bash ../scripts/preserve-uploads.sh save\n            ${clearTraps}`,
        'docker compose \\\n              -f docker-compose.yml \\\n              -f docker-compose.staging.yml \\\n              up -d --no-build --force-recreate backend frontend ettametta-ollama redis-queue',
    ]);
    assert.deepEqual(codeBetween(stage, ends[4], stageOrder[5]), []);
    assert.deepEqual(codeBetween(stage, ends[6], stageOrder[7]), []);
    assert.equal(count(stage, clearTraps), 1);
    // Stage starts the images it built and rehearsed; it never rebuilds them on the way up.
    assert.ok(!/up -d --build|compose[^\n]* build /.test(stage.slice(stageOrder[4])), 'stage builds again after the rehearsal');
    // The manual stage deploy follows the same order.
    const manual = fs.readFileSync(path.join(root, 'scripts/deploy_stage_safe.sh'), 'utf8');
    const manualOrder = inOrder(manual, [
        'bash ../scripts/pre-deploy-dump.sh ag-dashboard-db "${HOME:?}/backups/stage-pre-deploy" "before-$(git rev-parse --short HEAD)" || exit 1',
        'RUNNING_BACKEND_IMAGE=$(docker inspect -f \'{{.Image}}\' ag-dashboard-backend 2>/dev/null || true)\n',
        'trap \'bash ../scripts/rehearsed-backend-image.sh restore "$RUNNING_BACKEND_IMAGE" || true\' EXIT\n',
        'docker compose -f docker-compose.yml -f docker-compose.prod.yml build backend frontend\n',
        'BUILT_BACKEND_IMAGE=ag-extension-dashboard-backend:latest RUNNING_BACKEND_IMAGE="$RUNNING_BACKEND_IMAGE" \\\n    bash ../scripts/migration-rehearsal.sh ag-dashboard-db "${HOME:?}/backups/stage-pre-deploy" "before-$(git rev-parse --short HEAD)" \\\n    docker-compose.yml docker-compose.prod.yml || exit 1\n',
        verify('stage-pre-deploy'),
        `  ${clearTraps}`,
        'docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build --remove-orphans',
    ]);
    assert.deepEqual(codeBetween(manual, ends[4], manualOrder[5]), []);
    assert.deepEqual(codeBetween(manual, ends[6], manualOrder[7]), []);
    assert.equal(count(manual, clearTraps), 1);
    assert.ok(!/up -d --build/.test(manual));
});

test('a failed batch of the production bake fails the build, so no deploy takes the previous image for the one it built', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/deploy-all.yml'), 'utf8');
    // Every job's copy (production's, and the disabled testing job's).
    const bodies = [];
    for (let start = workflow.indexOf('run_bake() {'); start >= 0; start = workflow.indexOf('run_bake() {', start + 1)) {
        bodies.push(workflow.slice(start, workflow.indexOf('\n              }\n', start) + '\n              }\n'.length));
    }
    assert.ok(bodies.length >= 2 && workflow.slice(workflow.indexOf('\n  deploy-production:')).includes('run_bake() {'));
    // The deploy calls it as a condition (`if ! BAKE_OUTPUT=$(run_bake 2>&1)`), where `set -e` is off.
    assert.match(workflow, /if ! BAKE_OUTPUT=\$\(run_bake 2>&1\); then/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bake-'));
    fs.writeFileSync(path.join(dir, 'docker'), '#!/usr/bin/env bash\ncase "$*" in *"$FAILING"*) exit 1 ;; esac\n', { mode: 0o755 });
    const run = (body, failing) => spawnSync('bash', ['-c', `set -e\n${body}\nif ! out=$(run_bake 2>&1); then echo bake-failed; else echo bake-passed; fi`], {
        encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, HOME: dir, FAILING: failing },
    }).stdout.trim();
    try {
        for (const body of bodies) {
            assert.ok(body.includes('docker-bake.hcl backend frontend') && body.includes('agent-zero crew-ai discovery-scraper'));
            assert.equal(run(body, 'docker-bake.hcl backend frontend'), 'bake-failed', 'a failed backend build passed');
            assert.equal(run(body, 'agent-zero crew-ai'), 'bake-failed');
            assert.equal(run(body, 'no batch fails'), 'bake-passed');
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a deploy that stops before its cutover puts the backend tag back on the running image; one past it does not', () => {
    const sources = [
        ['.github/workflows/deploy-all.yml', 'BACKEND_AT_START'],
        ['.github/workflows/deploy-stage.yml', 'RUNNING_BACKEND_IMAGE'],
        ['scripts/deploy_stage_safe.sh', 'RUNNING_BACKEND_IMAGE'],
    ];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagback-'));
    const log = path.join(dir, 'calls.log');
    // Records every tag; with FAKE_TAG_FAIL set, tagging fails.
    fs.writeFileSync(path.join(dir, 'docker'), `#!/usr/bin/env bash\n[ "$1" != tag ] || echo "docker $*" >> "${log}"\n[ "$1" != tag ] || [ -z "\${FAKE_TAG_FAIL:-}" ]\n`, { mode: 0o755 });
    // The deploys run from ag-extension-dashboard/, where the trap finds the helper.
    const cwd = path.join(root, 'ag-extension-dashboard');
    try {
        for (const [file, variable] of sources) {
            const text = fs.readFileSync(path.join(root, file), 'utf8');
            const lines = text.split('\n').map(line => line.trim());
            const at = lines.findIndex(line => line === `trap 'bash ../scripts/rehearsed-backend-image.sh restore "$${variable}" || true' EXIT`);
            assert.ok(at >= 0, `${file} sets no tag-back trap`);
            assert.equal(lines[at + 1], "trap 'exit 1' HUP INT TERM", `${file}: a signal would not wait for the running command`);
            let traps = `${lines[at]}\n${lines[at + 1]}`;
            const run = (value, body, { signal = false, env = {}, from = cwd } = {}) => {
                fs.writeFileSync(log, '');
                const shell = `set -e\n${variable}=${value}\n${traps}\n${body}`;
                const options = { cwd: from, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...env } };
                let result;
                if (signal) {
                    // The shell is signalled while a build (its own process, which retags at its end) is
                    // still running; the build outlives a shell that exits at once, so wait for it too.
                    const started = path.join(dir, 'build-started');
                    fs.rmSync(started, { force: true });
                    options.env.BUILD_STARTED = started;
                    result = spawnSync('bash', ['-c', 'bash -c "$1" & pid=$!; for _ in $(seq 1 600); do [ -e "$2" ] && break; sleep 0.05; done; kill -TERM "$pid"; wait "$pid"; status=$?; sleep 1.5; exit "$status"', 'deploy', shell, started], options);
                } else {
                    result = spawnSync('bash', ['-c', shell], options);
                }
                return { tags: fs.readFileSync(log, 'utf8').trim(), status: result.status, stdout: result.stdout, stderr: result.stderr };
            };
            const restored = 'docker tag sha256:running ag-extension-dashboard-backend:latest';
            const stopped = run('sha256:running', 'false');
            assert.equal(stopped.tags, restored, `${file}: a stop left the new image tagged`);
            assert.match(stopped.stderr, /ag-extension-dashboard-backend:latest points at the backend image from before this deploy again\./);
            assert.equal(stopped.status, 1);
            // The step keeps its own exit status, whatever the trap meets.
            assert.equal(run('sha256:running', 'exit 7').status, 7, `${file}: the trap changed the step's exit status`);
            assert.equal(run('sha256:running', 'exit 7', { from: dir }).status, 7, `${file}: a trap that cannot run its helper changed the exit status`);
            assert.equal(run('sha256:running', 'trap - EXIT HUP INT TERM\nfalse').tags, '', `${file}: a stop after the rehearsal moved the tag`);
            // It warns when it cannot put the tag back, or has no image to put it on.
            const unknown = run('', 'false');
            assert.equal(unknown.tags, '', `${file}: tagged without a running image`);
            assert.match(unknown.stderr, /::warning::No backend was running when this deploy began, so ag-extension-dashboard-backend:latest may point at an image that was not rehearsed/);
            assert.equal(unknown.status, 1);
            const stuck = run('sha256:running', 'exit 3', { env: { FAKE_TAG_FAIL: '1' } });
            assert.match(stuck.stderr, /::warning::ag-extension-dashboard-backend:latest could not be pointed back at the backend image from before this deploy \(sha256:running\)/);
            assert.equal(stuck.status, 3);
            const build = 'bash -c "touch \\"\\$BUILD_STARTED\\"; sleep 1; docker tag sha256:new ag-extension-dashboard-backend:latest"';
            const signalled = run('sha256:running', build, { signal: true });
            assert.equal(signalled.tags.split('\n').at(-1), restored, `${file}: a signal during the build left the unrehearsed image tagged`);
            assert.equal(signalled.status, 1);
            // A check before the cutover that finds another image tagged stops the deploy, and the trap
            // puts the tag back on the running image (the check itself only reads).
            const records = path.join(dir, 'records');
            fs.mkdirSync(records, { recursive: true });
            fs.writeFileSync(path.join(records, 'rehearsed-backend-image'), 'sha256:rehearsed\n');
            const checked = run('sha256:running', `bash ../scripts/rehearsed-backend-image.sh verify "${records}" || exit 1\ntrap - EXIT HUP INT TERM\necho cutover`);
            assert.equal(checked.status, 1);
            assert.ok(!checked.stdout.includes('cutover'));
            assert.equal(checked.tags, restored);
            if (file === sources[0][0]) {
                // Control: with the EXIT trap alone, the same signal lets the build retag afterwards,
                // so the case above does test the signal trap.
                const exitOnly = traps;
                traps = lines[at];
                assert.equal(run('sha256:running', build, { signal: true }).tags.split('\n').at(-1), 'docker tag sha256:new ag-extension-dashboard-backend:latest');
                traps = exitOnly;
            }
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('the cutover checks that the tag is still the image the rehearsal passed, and the tag goes back only where it moved', () => {
    const helper = path.join(__dirname, 'rehearsed-backend-image.sh');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsed-'));
    const log = path.join(dir, 'calls.log');
    // The tag points at $FAKE_CURRENT (no image when it is empty); every tag is recorded.
    fs.writeFileSync(path.join(dir, 'docker'), [
        '#!/usr/bin/env bash',
        `case "$1" in image) [ -n "\${FAKE_CURRENT:-}" ] && echo "$FAKE_CURRENT" ;; tag) echo "docker $*" >> "${log}"; [ -z "\${FAKE_TAG_FAIL:-}" ] ;; esac`,
        '',
    ].join('\n'), { mode: 0o755 });
    const call = (args, env = {}) => {
        fs.writeFileSync(log, '');
        const result = spawnSync('bash', [helper, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...env } });
        return { status: result.status, stdout: result.stdout, stderr: result.stderr, tags: fs.readFileSync(log, 'utf8').trim() };
    };
    try {
        const record = path.join(dir, 'rehearsed-backend-image');
        const missing = call(['verify', dir], { FAKE_CURRENT: 'sha256:new' });
        assert.equal(missing.status, 1);
        assert.match(missing.stderr, /::error::No passed migration rehearsal is recorded in \S+rehearsed-backend-image, so the deploy stops here\. Deploy again\./);
        assert.equal(missing.tags, '');
        fs.writeFileSync(record, 'sha256:new\n');
        const same = call(['verify', dir], { FAKE_CURRENT: 'sha256:new' });
        assert.equal(same.status, 0, same.stderr);
        assert.match(same.stdout, /The backend starts from the image the migration rehearsal passed \(sha256:new\)/);
        const moved = call(['verify', dir], { FAKE_CURRENT: 'sha256:other' });
        assert.equal(moved.status, 1);
        assert.match(moved.stderr, /::error::ag-extension-dashboard-backend:latest points at sha256:other, not at the image the migration rehearsal passed \(sha256:new\): another image was tagged after the rehearsal, so the deploy stops here\./);
        // A plain check only reads; with --repair (after the cutover, where the backend runs the
        // rehearsed image) it points the tag back at that image.
        assert.equal(moved.tags, '');
        const repaired = call(['verify', '--repair', dir], { FAKE_CURRENT: 'sha256:other' });
        assert.equal(repaired.status, 1);
        assert.equal(repaired.tags, 'docker tag sha256:new ag-extension-dashboard-backend:latest');
        assert.match(repaired.stderr, /ag-extension-dashboard-backend:latest points at the image the migration rehearsal passed again\./);
        assert.equal(call(['verify', '--repair', dir], { FAKE_CURRENT: 'sha256:new' }).status, 0);
        const stuck = call(['verify', '--repair', dir], { FAKE_CURRENT: 'sha256:other', FAKE_TAG_FAIL: '1' });
        assert.equal(stuck.status, 1);
        assert.match(stuck.stderr, /::warning::ag-extension-dashboard-backend:latest could not be pointed back at the image the migration rehearsal passed \(sha256:new\)/);
        assert.equal(call(['verify', dir], { FAKE_CURRENT: '' }).status, 1);
        // Putting the tag back: only where it moved, never failing its caller.
        const back = call(['restore', 'sha256:running'], { FAKE_CURRENT: 'sha256:new' });
        assert.equal(back.tags, 'docker tag sha256:running ag-extension-dashboard-backend:latest');
        assert.equal(back.status, 0);
        const already = call(['restore', 'sha256:running'], { FAKE_CURRENT: 'sha256:running' });
        assert.deepEqual([already.tags, already.stderr, already.status], ['', '', 0]);
        const named = call(['restore', 'sha256:running'], { FAKE_CURRENT: 'sha256:new', BACKEND_IMAGE_TAG: 'backend:stage' });
        assert.equal(named.tags, 'docker tag sha256:running backend:stage');
        assert.equal(call(['restore', 'sha256:running'], { FAKE_CURRENT: 'sha256:new', FAKE_TAG_FAIL: '1' }).status, 0);
        assert.equal(call(['restore', ''], { FAKE_CURRENT: 'sha256:new' }).status, 0);
        assert.equal(call(['unknown']).status, 2);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
