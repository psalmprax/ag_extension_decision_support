'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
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
// exists while $FAKE_STATE/volume does. `run`, `compose`, `image`, `inspect`, `info` and `volume`
// answer as Docker would. Every call is appended to $FAKE_LOG.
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
        [ "\${FAKE_FAIL:-}" != readiness ] || { echo "Required migration-owned tables missing: shared_answer_retention_state" >&2; exit 1; } ;;
      *) echo "unexpected docker run" >&2; exit 99 ;;
    esac ;;
  rm)
    echo "rm \${*:2}" >> "$FAKE_LOG"
    case " $* " in *" ${isolated} "*) rm -f "$FAKE_STATE/running" ;; esac ;;
  container)
    echo "container \${*:2}" >> "$FAKE_LOG"
    [ -f "$FAKE_STATE/running" ] || exit 1
    case "$*" in *State.Running*) echo true ;; esac ;;
  volume)
    echo "volume \${*:2}" >> "$FAKE_LOG"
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

function rehearse(env = {}, newestDump = dumpText, { leftover = false, keptLogs = [], terminate = false, composeFiles = ['docker-compose.yml', 'docker-compose.prod.yml'] } = {}) {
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
    for (const name of keptLogs) fs.writeFileSync(path.join(dumps, name), 'an earlier rehearsal\'s message\n');
    if (leftover) for (const name of ['running', 'volume']) fs.writeFileSync(path.join(state, name), '');
    const log = path.join(dir, 'calls.log');
    fs.writeFileSync(log, '');
    const args = [script, live, dumps, label, ...composeFiles];
    // Terminated: the deploy's session or the step's time limit ended the rehearsal while its copy
    // was starting (the fake pg_isready marks that moment, however slow the machine).
    const command = terminate
        ? ['-c', 'bash "$@" & pid=$!; for _ in $(seq 1 600); do [ -e "$FAKE_STATE/waiting" ] && break; sleep 0.05; done; kill -TERM "$pid"; wait "$pid"', 'deploy', ...args]
        : args;
    const result = spawnSync('bash', command, {
        cwd: dir,
        encoding: 'utf8',
        input: 'echo the rest of the deploy script\n',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_BIN: bin, FAKE_STATE: state, ...env },
    });
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
    const keptPath = path.join(dumps, `migration-rehearsal_${label}.log`);
    const kept = fs.existsSync(keptPath) ? fs.readFileSync(keptPath, 'utf8') : null;
    const files = fs.readdirSync(dumps).sort();
    const leftBehind = ['running', 'volume'].filter(name => fs.existsSync(path.join(state, name)));
    fs.rmSync(dir, { recursive: true, force: true });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls, kept, files, leftBehind };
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
    // The backend steps: the compose image, in the copy's network namespace, against the copy only.
    const runs = calls.filter(call => call.startsWith('run --rm --name ag-migration-rehearsal-backend '));
    const migrate = runs.find(run => run.includes('-- ./node_modules/.bin/prisma migrate deploy'));
    const readiness = runs.find(run => run.includes('-- node dist/scripts/checkSchemaReadiness.js'));
    for (const run of [migrate, readiness]) {
        assert.ok(run);
        assert.match(run, new RegExp(`--network container:${isolated} --oom-score-adj 500 --entrypoint /usr/bin/tini `));
        assert.match(run, /DATABASE_URL=postgresql:\/\/appuser@127\.0\.0\.1:5432\/migration_rehearsal\?schema=public ag-extension-dashboard-backend:latest --/);
    }
    assert.ok(calls.indexOf(migrate) < calls.indexOf(readiness));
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
    assert.match(unknown.stderr, /::warning::No backend was running, so ag-extension-dashboard-backend:latest still points at the image that was not rehearsed; do not run docker compose up for the backend until a deploy passes\./);
    const stuck = rehearse({ ...images, FAKE_TAG_FAIL: '1', FAKE_FAIL: 'migrate' });
    assert.match(stuck.stderr, /::warning::ag-extension-dashboard-backend:latest still points at the image that was not rehearsed/);
    // Even a call the rehearsal refuses outright moves the tag back.
    const misused = rehearse(images, dumpText, { composeFiles: [] });
    assert.equal(misused.status, 2);
    assert.ok(misused.calls.includes('tag sha256:running ag-extension-dashboard-backend:latest'));
    // Ended by a signal (the session went away, or the step's time limit): the tag still moves back.
    const ended = rehearse({ ...images, FAKE_SLOW_READY: '1' }, dumpText, { terminate: true });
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

test('keeps an earlier rehearsal\'s migration message only as long as its dump', () => {
    const { status, stderr, files } = rehearse({}, dumpText, { keptLogs: ['migration-rehearsal_before-gone.log', 'migration-rehearsal_before-other.log'] });
    assert.equal(status, 0, stderr);
    assert.ok(!files.includes('migration-rehearsal_before-gone.log'), 'a message whose dump was rotated away was kept');
    assert.ok(files.includes('migration-rehearsal_before-other.log'), 'a message whose dump is still kept was removed');
});

test('stops the deploy when the new backend would refuse to start on the migrated copy', () => {
    const result = rehearse({ FAKE_FAIL: 'readiness' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /shared_answer_retention_state/);
    assert.match(result.stderr, /the new backend would refuse to start on the migrated database/);
    assert.ok(removedAtEnd(result));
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

test('both deploys rehearse after their dump and before the database password or any running service changes, with the image they built', () => {
    const order = (text, markers) => markers.map(marker => {
        const index = text.indexOf(marker);
        assert.ok(index >= 0, `missing: ${marker}`);
        return index;
    });
    const production = fs.readFileSync(path.join(root, '.github/workflows/deploy-all.yml'), 'utf8');
    const job = production.slice(production.indexOf('\n  deploy-production:'));
    const productionOrder = order(job, [
        'BACKEND_AT_START=$(docker inspect -f \'{{.Image}}\' ag-dashboard-backend 2>/dev/null || true)\n',
        'docker buildx bake --allow=fs="${HOME:?}" --load -f docker-bake.hcl backend frontend',
        'bash ../scripts/pre-deploy-dump.sh ag-dashboard-db "${HOME:?}/backups/pre-deploy" "before-$(git rev-parse --short HEAD)"',
        'BUILT_BACKEND_IMAGE=ag-extension-dashboard-backend:latest RUNNING_BACKEND_IMAGE="$BACKEND_AT_START" \\\n              bash ../scripts/migration-rehearsal.sh ag-dashboard-db "${HOME:?}/backups/pre-deploy" "before-$(git rev-parse --short HEAD)" \\\n              docker-compose.yml docker-compose.prod.yml docker-compose.agents.yml || exit 1\n            trap - EXIT HUP INT TERM',
        'docker rm -f ag-discovery-scraper ag-agent-zero ag-crew-ai',
        'ALTER ROLE CURRENT_USER WITH PASSWORD',
        '--force-recreate --remove-orphans --no-build backend frontend agent-zero crew-ai discovery-scraper',
    ]);
    assert.deepEqual([...productionOrder].sort((a, b) => a - b), productionOrder);
    assert.ok(!/\n {6}- name:/.test(job.slice(productionOrder[0], productionOrder[3])), 'the running image is read in another step than the rehearsal');
    // Until the rehearsal passes, a stop of the step puts the backend's tag back on the running image.
    const stepStart = job.lastIndexOf('script: |', productionOrder[0]);
    const tagBack = '\n            trap \'[ -z "$BACKEND_AT_START" ] || docker tag "$BACKEND_AT_START" ag-extension-dashboard-backend:latest >/dev/null 2>&1 || true\' EXIT\n';
    assert.ok(job.indexOf(tagBack, stepStart) > productionOrder[0] && job.indexOf(tagBack, stepStart) < productionOrder[1], 'the tag is not guarded from the start of the build step');
    // Between the build and the rehearsal, only containers that are not running are removed.
    const rehearsal = productionOrder[3];
    const removals = job.slice(productionOrder[1], rehearsal).split('\n')
        .filter(line => /docker (rm|stop|kill|restart)\b|compose\b.*\b(up|down|stop|restart)\b/.test(line) && !line.trim().startsWith('#'));
    assert.deepEqual(removals.map(line => line.trim()), ['docker rm -f "$c" 2>/dev/null || true']);
    assert.match(job.slice(productionOrder[1], rehearsal), /if \[ "\$\(docker inspect -f '\{\{\.State\.Status\}\}' "\$c" 2>\/dev\/null\)" != "running" \]; then\n\s+docker rm -f "\$c"/);
    const bake = fs.readFileSync(path.join(root, 'ag-extension-dashboard/docker-bake.hcl'), 'utf8');
    assert.match(bake, /target "backend" \{[^}]*tags\s*=\s*\["ag-extension-dashboard-backend:latest"\]/);
    const stage = fs.readFileSync(path.join(root, '.github/workflows/deploy-stage.yml'), 'utf8');
    const stageOrder = order(stage, [
        'bash ../scripts/pre-deploy-dump.sh ag-dashboard-db "${HOME:?}/backups/stage-pre-deploy" "before-$(git rev-parse --short HEAD)"',
        'RUNNING_BACKEND_IMAGE=$(docker inspect -f \'{{.Image}}\' ag-dashboard-backend 2>/dev/null || true)\n',
        'trap \'[ -z "$RUNNING_BACKEND_IMAGE" ] || docker tag "$RUNNING_BACKEND_IMAGE" ag-extension-dashboard-backend:latest >/dev/null 2>&1 || true\' EXIT\n',
        'docker compose -f docker-compose.yml -f docker-compose.staging.yml build backend frontend\n',
        'BUILT_BACKEND_IMAGE=ag-extension-dashboard-backend:latest RUNNING_BACKEND_IMAGE="$RUNNING_BACKEND_IMAGE" \\\n              bash ../scripts/migration-rehearsal.sh ag-dashboard-db "${HOME:?}/backups/stage-pre-deploy" "before-$(git rev-parse --short HEAD)" \\\n              docker-compose.yml docker-compose.staging.yml || exit 1\n            trap - EXIT HUP INT TERM',
        'bash ../scripts/preserve-uploads.sh save',
        'up -d --no-build --force-recreate backend frontend ettametta-ollama redis-queue',
    ]);
    assert.deepEqual([...stageOrder].sort((a, b) => a - b), stageOrder);
    // Stage starts the images it built and rehearsed; it never rebuilds them on the way up.
    assert.ok(!/up -d --build|compose[^\n]* build /.test(stage.slice(stageOrder[4])), 'stage builds again after the rehearsal');
    // The manual stage deploy follows the same order.
    const manual = fs.readFileSync(path.join(root, 'scripts/deploy_stage_safe.sh'), 'utf8');
    const manualOrder = order(manual, [
        'bash ../scripts/pre-deploy-dump.sh ag-dashboard-db "${HOME:?}/backups/stage-pre-deploy" "before-$(git rev-parse --short HEAD)" || exit 1',
        'RUNNING_BACKEND_IMAGE=$(docker inspect -f \'{{.Image}}\' ag-dashboard-backend 2>/dev/null || true)\n',
        'trap \'[ -z "$RUNNING_BACKEND_IMAGE" ] || docker tag "$RUNNING_BACKEND_IMAGE" ag-extension-dashboard-backend:latest >/dev/null 2>&1 || true\' EXIT\n',
        'docker compose -f docker-compose.yml -f docker-compose.prod.yml build backend frontend\n',
        'BUILT_BACKEND_IMAGE=ag-extension-dashboard-backend:latest RUNNING_BACKEND_IMAGE="$RUNNING_BACKEND_IMAGE" \\\n    bash ../scripts/migration-rehearsal.sh ag-dashboard-db "${HOME:?}/backups/stage-pre-deploy" "before-$(git rev-parse --short HEAD)" \\\n    docker-compose.yml docker-compose.prod.yml || exit 1\n  trap - EXIT HUP INT TERM',
        'up -d --no-build --remove-orphans',
    ]);
    assert.deepEqual([...manualOrder].sort((a, b) => a - b), manualOrder);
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

test('a deploy that stops before its rehearsal passes puts the backend tag back on the running image; one past it does not', () => {
    const sources = [
        ['.github/workflows/deploy-all.yml', 'BACKEND_AT_START'],
        ['.github/workflows/deploy-stage.yml', 'RUNNING_BACKEND_IMAGE'],
        ['scripts/deploy_stage_safe.sh', 'RUNNING_BACKEND_IMAGE'],
    ];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagback-'));
    const log = path.join(dir, 'calls.log');
    fs.writeFileSync(path.join(dir, 'docker'), `#!/usr/bin/env bash\necho "docker $*" >> "${log}"\n`, { mode: 0o755 });
    try {
        for (const [file, variable] of sources) {
            const text = fs.readFileSync(path.join(root, file), 'utf8');
            const lines = text.split('\n').map(line => line.trim());
            const at = lines.findIndex(line => line.startsWith(`trap '[ -z "$${variable}" ]`) && line.endsWith("' EXIT"));
            assert.ok(at >= 0, `${file} sets no tag-back trap`);
            assert.equal(lines[at + 1], "trap 'exit 1' HUP INT TERM", `${file}: a signal would not wait for the running command`);
            let traps = `${lines[at]}\n${lines[at + 1]}`;
            const run = (value, body, signal = false) => {
                fs.writeFileSync(log, '');
                const shell = `set -e\n${variable}=${value}\n${traps}\n${body}`;
                if (signal) {
                    // The shell is signalled while a build (its own process, which retags at its end) is
                    // still running; the build outlives a shell that exits at once, so wait for it too.
                    const started = path.join(dir, 'build-started');
                    fs.rmSync(started, { force: true });
                    spawnSync('bash', ['-c', 'bash -c "$1" & pid=$!; for _ in $(seq 1 600); do [ -e "$2" ] && break; sleep 0.05; done; kill -TERM "$pid"; wait "$pid"; sleep 1.5', 'deploy', shell, started],
                        { env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, BUILD_STARTED: started } });
                } else {
                    spawnSync('bash', ['-c', shell], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
                }
                return fs.readFileSync(log, 'utf8').trim();
            };
            const restored = 'docker tag sha256:running ag-extension-dashboard-backend:latest';
            assert.equal(run('sha256:running', 'false'), restored, `${file}: a stop left the new image tagged`);
            assert.equal(run('sha256:running', 'trap - EXIT HUP INT TERM\nfalse'), '', `${file}: a stop after the rehearsal moved the tag`);
            assert.equal(run('', 'false'), '', `${file}: tagged without a running image`);
            const build = 'bash -c "touch \\"\\$BUILD_STARTED\\"; sleep 1; docker tag sha256:new ag-extension-dashboard-backend:latest"';
            assert.equal(run('sha256:running', build, true).split('\n').at(-1), restored,
                `${file}: a signal during the build left the unrehearsed image tagged`);
            if (file === sources[0][0]) {
                // Control: with the EXIT trap alone, the same signal lets the build retag afterwards,
                // so the case above does test the signal trap.
                const exitOnly = traps;
                traps = lines[at];
                assert.equal(run('sha256:running', build, true).split('\n').at(-1), 'docker tag sha256:new ag-extension-dashboard-backend:latest');
                traps = exitOnly;
            }
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
