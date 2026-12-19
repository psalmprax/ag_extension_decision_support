'use strict';

// The database dumps that guard deploys and the daily backups, run against stand-in docker and
// pg_dump commands, and the deploy steps that must not undo anything on their own.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WORKFLOWS = path.join(ROOT, '.github', 'workflows');
const PRE_DEPLOY = path.join(__dirname, 'pre-deploy-dump.sh');
const SIDECAR = path.join(ROOT, 'ag-extension-dashboard', 'scripts', 'db-backup-sidecar.sh');
const DEPLOY = fs.readFileSync(path.join(WORKFLOWS, 'deploy-all.yml'), 'utf8');
const SSL = fs.readFileSync(path.join(WORKFLOWS, 'ssl-cert-fix.yml'), 'utf8');

// How a real plain dump ends (pg_dump 16.15): the completion line, then the \unrestrict line.
const COMPLETE = [
  '--', '-- PostgreSQL database dump', '--', '', 'CREATE TABLE public.users (id uuid);', '', '',
  '--', '-- PostgreSQL database dump complete', '--', '', '\\unrestrict JZZMWzBdRGc78h2L9Xz6bS6bxZWP5QCpDAN9joURI', '', '',
].join('\n');
const DUMPS = {
  complete: { out: COMPLETE, exit: 0 },
  failed: { out: '--\n-- PostgreSQL database dump\n--\nCREATE TA', exit: 1 }, // pg_dump stopped partway
  truncated: { out: '--\n-- PostgreSQL database dump\n--\nCREATE TABLE public.users (id uuid);\n', exit: 0 },
};

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'backup-'));
}

/**
 * A stand-in command that prints `dump.out` and exits with `dump.exit`, but only when called
 * with exactly `expected` arguments; any other call exits 97 and prints nothing.
 */
function standIn(bin, name, dump, expected) {
  const dataFile = path.join(bin, `${name}.out`);
  fs.writeFileSync(dataFile, dump.out);
  const quoted = expected.map((arg) => `'${arg.replace(/'/g, "'\\''")}'`).join(' ');
  fs.writeFileSync(path.join(bin, name), [
    '#!/bin/bash',
    `want=(${quoted})`,
    '[ "$#" -eq "${#want[@]}" ] || { echo "unexpected call: $*" >&2; exit 97; }',
    'args=("$@")',
    'for i in "${!want[@]}"; do [ "${args[$i]}" = "${want[$i]}" ] || { echo "unexpected argument: ${args[$i]}" >&2; exit 97; }; done',
    `cat '${dataFile}'`,
    `exit ${dump.exit}`,
    '',
  ].join('\n'), { mode: 0o755 });
}

const DOCKER_ARGS = ['exec', 'ag-dashboard-db', 'sh', '-c', 'pg_dump --no-owner -U "${POSTGRES_USER:-postgres}" "${POSTGRES_DB:-postgres}"'];

function preDeploy(dump, { existing = [], label = 'abc1234', dockerArgs = DOCKER_ARGS } = {}) {
  const dir = tmp();
  try {
    const bin = path.join(dir, 'bin');
    const out = path.join(dir, 'dumps');
    fs.mkdirSync(bin);
    fs.mkdirSync(out);
    standIn(bin, 'docker', dump, dockerArgs);
    existing.forEach((name, i) => {
      const file = path.join(out, name);
      fs.writeFileSync(file, 'old');
      const when = new Date(Date.now() - (existing.length - i) * 3600e3);
      fs.utimesSync(file, when, when);
    });
    const result = spawnSync('bash', [PRE_DEPLOY, 'ag-dashboard-db', out, label], {
      env: { PATH: `${bin}:/usr/bin:/bin`, KEEP: '3' }, encoding: 'utf8',
    });
    const files = fs.readdirSync(out).sort();
    const newest = files.find((name) => name.endsWith(`_${label}.sql.gz`));
    const file = newest ? path.join(out, newest) : null;
    const content = file ? spawnSync('gzip', ['-dc', file], { encoding: 'utf8' }).stdout : '';
    const mode = file ? fs.statSync(file).mode & 0o777 : null;
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, files, content, mode };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the pre-deploy dump keeps a finished dump, readable by its owner only, and the newest few', () => {
  const run = preDeploy(DUMPS.complete, { existing: ['a.sql.gz', 'b.sql.gz', 'c.sql.gz'] });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.equal(run.content, COMPLETE);
  assert.equal(run.mode, 0o600);
  assert.equal(run.files.length, 3, `kept: ${run.files.join(', ')}`);
  assert.ok(!run.files.includes('a.sql.gz'), 'the oldest dump goes first');
  assert.ok(!run.files.some((name) => name.endsWith('.tmp')));
});

test('a migration rehearsal\'s kept message goes with the last dump of its label', () => {
  const run = preDeploy(DUMPS.complete, {
    existing: ['20261210_000000_before-gone.sql.gz', '20261211_000000_before-kept.sql.gz', '20261212_000000_before-kept.sql.gz',
      'migration-rehearsal_before-gone.log', 'migration-rehearsal_before-kept.log', 'migration-rehearsal_before-none.log', 'rehearsed-backend-image'],
  });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.ok(!run.files.includes('20261210_000000_before-gone.sql.gz'));
  assert.ok(!run.files.includes('migration-rehearsal_before-gone.log'), 'a message outlived the last dump of its label');
  assert.ok(!run.files.includes('migration-rehearsal_before-none.log'), 'a message with no dump at all was kept');
  assert.ok(run.files.includes('migration-rehearsal_before-kept.log'), 'a message whose label still has a dump was removed');
  assert.ok(run.files.includes('rehearsed-backend-image'), 'the record of the last rehearsed image was removed');
});

for (const kind of ['failed', 'truncated']) {
  test(`the pre-deploy dump stops the deploy on a ${kind} dump, keeps the older dumps and leaves no partial file`, () => {
    const run = preDeploy(DUMPS[kind], { existing: ['a.sql.gz', 'b.sql.gz', 'c.sql.gz'] });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /::error::The database could not be dumped before the deploy/);
    assert.deepEqual(run.files, ['a.sql.gz', 'b.sql.gz', 'c.sql.gz']);
  });
}

test('the pre-deploy dump stops when it reaches the wrong container or database', () => {
  const run = preDeploy(DUMPS.complete, { dockerArgs: ['exec', 'another-db', 'sh', '-c', 'pg_dump'] });
  assert.equal(run.status, 1);
});

test('the pre-deploy dump refuses a label that is not a plain name', () => {
  assert.equal(preDeploy(DUMPS.complete, { label: '../x' }).status, 2);
});

/** One round of the backup service: its loop ends at the stand-in sleep. */
function sidecar(dump) {
  const dir = tmp();
  try {
    const bin = path.join(dir, 'bin');
    const backups = path.join(dir, 'backups');
    fs.mkdirSync(bin);
    fs.mkdirSync(backups);
    standIn(bin, 'pg_dump', dump, ['--no-owner', '--format=plain', 'ag_extension']);
    fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
    const good = path.join(backups, 'ag_extension_20260101_000000.sql.gz');
    fs.writeFileSync(good, 'an older good dump');
    const old = new Date(Date.now() - 10 * 86400e3);
    fs.utimesSync(good, old, old);
    const result = spawnSync('sh', [SIDECAR], {
      env: { PATH: `${bin}:/usr/bin:/bin`, BACKUP_DIR: backups, PGDATABASE: 'ag_extension', BACKUP_RETENTION_DAYS: '7' },
      encoding: 'utf8',
    });
    return { log: result.stdout + result.stderr, files: fs.readdirSync(backups).sort() };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the backup service keeps a finished dump and then prunes old ones', () => {
  const run = sidecar(DUMPS.complete);
  assert.match(run.log, /\[db-backup\] ok ag_extension_\d{8}_\d{6}\.sql\.gz/);
  assert.equal(run.files.length, 1);
  assert.notEqual(run.files[0], 'ag_extension_20260101_000000.sql.gz');
});

for (const kind of ['failed', 'truncated']) {
  test(`the backup service records a ${kind} dump as failed and prunes nothing`, () => {
    const run = sidecar(DUMPS[kind]);
    assert.match(run.log, /\[db-backup\] FAILED at/);
    assert.deepEqual(run.files, ['ag_extension_20260101_000000.sql.gz']);
  });
}

/** The production job's text, so the checks below cannot be met by the disabled test job. */
const PRODUCTION = DEPLOY.slice(DEPLOY.indexOf('\n  deploy-production:'));

test('the production deploy dumps the database before changing its password and before the cutover', () => {
  const dump = PRODUCTION.indexOf('bash ../scripts/pre-deploy-dump.sh ag-dashboard-db');
  const password = PRODUCTION.indexOf('Aligning the database role password with .env');
  const cutover = PRODUCTION.indexOf('up -d --no-build traefik ||');
  assert.ok(dump > 0 && password > dump && cutover > password, 'dump, then password alignment, then cutover');
  assert.match(PRODUCTION.slice(dump, dump + 200), /\|\| exit 1/, 'a failed dump must stop the deploy');
});

test('the production deploy starts the backup service only after the migrations, and never fails on it', () => {
  const migrate = PRODUCTION.indexOf('name: 4/5 Migrate');
  const health = PRODUCTION.indexOf('name: 5/5');
  const backups = PRODUCTION.indexOf('up -d --no-deps --force-recreate db-backup');
  assert.equal(PRODUCTION.indexOf('up -d --no-deps --force-recreate db-backup', backups + 1), -1, 'started once');
  assert.ok(backups > migrate && backups < health, 'after the migrations step, before the health checks');
  assert.match(PRODUCTION.slice(backups, backups + 250), /\|\| echo "::warning::/, 'a backup problem must not fail the deploy');
});

test('no deploy script or workflow records migrations as applied on its own', () => {
  const files = [
    ...fs.readdirSync(WORKFLOWS).filter((name) => /\.ya?ml$/.test(name)).map((name) => path.join(WORKFLOWS, name)),
    ...['scripts', 'ag-extension-dashboard/scripts'].flatMap((dir) => fs.readdirSync(path.join(ROOT, dir))
      .filter((name) => name.endsWith('.sh')).map((name) => path.join(ROOT, dir, name))),
  ];
  for (const file of files) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /migrate resolve --applied/, path.relative(ROOT, file));
  }
});

test('only a maintainer-forced renewal deletes the stored certificate', () => {
  assert.doesNotMatch(DEPLOY, /\brm\b[^\n]*acme\.json/, 'the deploy never deletes acme.json');
  const guard = SSL.indexOf('if [ "$FORCE_RENEW" = true ]; then');
  const end = SSL.indexOf('\n            else\n', guard);
  assert.ok(guard > 0 && end > guard, 'the deletion sits in a force_renew branch');
  const deletions = [...SSL.matchAll(/\brm\b[^\n]*acme\.json/g)].map((match) => match.index);
  assert.ok(deletions.length > 0);
  for (const at of deletions) assert.ok(at > guard && at < end, 'every acme.json deletion is inside the force_renew branch');
  assert.match(SSL, /FORCE_RENEW: \$\{\{ github\.event\.inputs\.force_renew == 'true' \}\}/);
  assert.match(SSL, /envs: ACME_EMAIL,FORCE_RENEW/);
});

const RESTORE = path.join(__dirname, 'restore-dump.sh');

/**
 * Runs restore-dump.sh against a stand-in docker that answers like the database container:
 * `busy` sessions connected, and a load that fails when `loadFails`. Returns the SQL it was sent.
 */
function restore({ busy = 0, loadFails = false, dump = COMPLETE } = {}) {
  const dir = tmp();
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const log = path.join(dir, 'sql.log');
    fs.writeFileSync(path.join(bin, 'docker'), [
      '#!/bin/bash',
      'cmd="${!#}"',
      'if [[ "$cmd" == *POSTGRES_DB* && "$cmd" == printf* ]]; then printf ag_extension; exit 0; fi',
      'input=$(cat)',
      `printf '%s\\n---\\n' "$input" >> '${log}'`,
      `if [[ "$input" == *pg_stat_activity* ]]; then echo ${busy}; exit 0; fi`,
      'if [[ "$input" == *information_schema.tables* ]]; then echo 108; exit 0; fi',
      `if [[ "$input" == *"dump complete"* ]]; then ${loadFails ? 'exit 3' : 'exit 0'}; fi`,
      'exit 0',
      '',
    ].join('\n'), { mode: 0o755 });
    const file = path.join(dir, 'dump.sql.gz');
    fs.writeFileSync(file, spawnSync('gzip', ['-c'], { input: dump }).stdout);
    const result = spawnSync('bash', [RESTORE, 'ag-dashboard-db', file], { env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    return { status: result.status, out: result.stdout + result.stderr, sql: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a restore swaps the loaded database in, keeping the one it replaces', () => {
  const run = restore();
  assert.equal(run.status, 0, run.out);
  assert.match(run.sql, /CREATE DATABASE "ag_extension_restore"/);
  assert.match(run.sql, /ALTER DATABASE "ag_extension" RENAME TO "ag_extension_before_restore_\d{14}";\nALTER DATABASE "ag_extension_restore" RENAME TO "ag_extension";/);
});

test('a restore refuses while anyone is connected, and changes nothing', () => {
  // Autovacuum workers on the freshly loaded copy are not people: only client sessions count.
  assert.match(fs.readFileSync(RESTORE, 'utf8'), /backend_type = 'client backend'/);
  const run = restore({ busy: 2 });
  assert.equal(run.status, 1);
  assert.match(run.out, /2 sessions are connected to ag_extension/);
  assert.doesNotMatch(run.sql, /CREATE DATABASE|RENAME/);
});

test('a dump that does not load leaves the live database alone and removes the half-loaded copy', () => {
  const run = restore({ loadFails: true });
  assert.equal(run.status, 1);
  assert.match(run.out, /The dump did not load, so ag_extension was not changed/);
  assert.doesNotMatch(run.sql, /RENAME/);
  assert.match(run.sql.split('dump complete').pop(), /DROP DATABASE IF EXISTS "ag_extension_restore"/);
});

test('a restore refuses an unfinished dump before touching anything', () => {
  const run = restore({ dump: DUMPS.truncated.out });
  assert.equal(run.status, 1);
  assert.equal(run.sql, '');
});

test('CI restores a backup of its database on the production image before the journeys run on it', () => {
  const e2e = fs.readFileSync(path.join(WORKFLOWS, 'e2e-real-backend.yml'), 'utf8');
  const drill = e2e.indexOf('name: Restore a backup of this database, as on production');
  assert.ok(drill > 0 && drill < e2e.indexOf('name: Run the officer'), 'the drill runs before the journeys');
  assert.match(e2e.slice(drill, drill + 1500), /bash scripts\/restore-dump\.sh "\$DB_CONTAINER" "\$RUNNER_TEMP\/broken\.sql\.gz"/);
  assert.match(e2e, /image: postgis\/postgis:15-3\.4/);
});

test('the deploy names dumps for what they hold, and the backup service cannot hold up the deploy', () => {
  assert.match(PRODUCTION, /pre-deploy-dump\.sh ag-dashboard-db "\$\{HOME:\?\}\/backups\/pre-deploy" "before-\$\(git rev-parse --short HEAD\)"/);
  assert.match(PRODUCTION, /timeout 300 docker compose [^\n]* pull --quiet db-backup/);
  assert.match(PRODUCTION, /timeout 60 docker compose [^\n]* up -d --no-deps --force-recreate db-backup/);
});

test('stage auto-deploy requires a fresh dump before extension DDL and backend recreation', () => {
  const stage = fs.readFileSync(path.join(WORKFLOWS, 'deploy-stage.yml'), 'utf8');
  const dump = stage.indexOf('bash ../scripts/pre-deploy-dump.sh ag-dashboard-db');
  const extensions = stage.indexOf('echo "=== ensure db extensions exist');
  const cutover = stage.indexOf('up -d --no-build --force-recreate backend frontend');
  assert.ok(dump > 0 && extensions > dump && cutover > extensions);
  assert.match(stage.slice(dump, dump + 240), /\|\| exit 1/);
  assert.match(stage.slice(dump, dump + 240), /backups\/stage-pre-deploy/);
});

test('stage auto-deploy refuses a head different from the tested workflow SHA', () => {
  const stage = fs.readFileSync(path.join(WORKFLOWS, 'deploy-stage.yml'), 'utf8');
  const fetch = stage.indexOf('git fetch --prune "$AUTH_URL"');
  const before = stage.indexOf('if [ "$(git rev-parse refs/remotes/origin/stage)" != "${{ github.sha }}" ]');
  const merge = stage.indexOf('git merge --ff-only refs/remotes/origin/stage');
  const after = stage.indexOf('if [ "$(git rev-parse HEAD)" != "${{ github.sha }}" ]');
  const dump = stage.indexOf('bash ../scripts/pre-deploy-dump.sh ag-dashboard-db');
  assert.ok(fetch > 0 && before > fetch && merge > before && after > merge && dump > after);
  assert.match(stage.slice(before, merge), /exit 1/);
  assert.match(stage.slice(after, dump), /exit 1/);
  assert.match(stage, /github\.ref == 'refs\/heads\/stage' && \(github\.event_name/);
});

test('manual stage safe deploy also stops before cutover when the dump fails', () => {
  const stage = fs.readFileSync(path.join(ROOT, 'scripts', 'deploy_stage_safe.sh'), 'utf8');
  const dump = stage.indexOf('bash ../scripts/pre-deploy-dump.sh ag-dashboard-db');
  const cutover = stage.indexOf('up -d --no-build --remove-orphans');
  assert.ok(dump > 0 && cutover > dump);
  // The dump's own line stops the deploy (the rehearsal after it has its own `|| exit 1`).
  assert.match(stage.slice(dump, stage.indexOf('\n', dump)), /\|\| exit 1$/);
});

test('retired legacy deploy rejects every environment without invoking git or docker', () => {
  const script = path.join(__dirname, 'deploy-safe.sh');
  const dir = tmp();
  try {
    const marker = path.join(dir, 'command-run');
    for (const command of ['git', 'docker', 'docker-compose']) {
      fs.writeFileSync(path.join(dir, command), '#!/bin/sh\ntouch "$MARKER"\nexit 0\n', { mode: 0o755 });
    }
    for (const args of [[], ['production'], ['prod'], ['stage'], ['staging'], ['unknown']]) {
      const result = spawnSync('bash', [script, ...args], {
        env: { ...process.env, PATH: dir + ':/usr/bin:/bin', MARKER: marker }, encoding: 'utf8',
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Legacy deploy disabled/);
      assert.equal(fs.existsSync(marker), false);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
