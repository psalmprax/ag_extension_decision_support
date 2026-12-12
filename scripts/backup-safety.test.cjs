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
const PRE_DEPLOY = path.join(__dirname, 'pre-deploy-dump.sh');
const SIDECAR = path.join(ROOT, 'ag-extension-dashboard', 'scripts', 'db-backup-sidecar.sh');
const DEPLOY = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'deploy-all.yml'), 'utf8');

const COMPLETE = '-- PostgreSQL database dump\nCREATE TABLE users (id uuid);\n--\n-- PostgreSQL database dump complete\n--\n';
const DUMPS = {
  complete: { out: COMPLETE, exit: 0 },
  failed: { out: '-- PostgreSQL database dump\nCREATE TA', exit: 1 }, // pg_dump stopped partway
  truncated: { out: '-- PostgreSQL database dump\nCREATE TABLE users (id uuid);\n', exit: 0 },
};

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'backup-'));
}

/** A stand-in command that prints `dump.out` and exits with `dump.exit`. */
function standIn(bin, name, dump) {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\ncat >/dev/null 2>&1 <&- || true\nprintf '%s' '${dump.out.replace(/'/g, "'\\''")}'\nexit ${dump.exit}\n`, { mode: 0o755 });
}

function preDeploy(dump, { existing = [], label = 'abc1234' } = {}) {
  const dir = tmp();
  try {
    const bin = path.join(dir, 'bin');
    const out = path.join(dir, 'dumps');
    fs.mkdirSync(bin);
    fs.mkdirSync(out);
    standIn(bin, 'docker', dump);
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
    const content = newest ? spawnSync('gzip', ['-dc', path.join(out, newest)], { encoding: 'utf8' }).stdout : '';
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, files, content };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the pre-deploy dump keeps a finished dump and the newest few', () => {
  const run = preDeploy(DUMPS.complete, { existing: ['a.sql.gz', 'b.sql.gz', 'c.sql.gz'] });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.equal(run.content, COMPLETE);
  assert.equal(run.files.length, 3, `kept: ${run.files.join(', ')}`);
  assert.ok(!run.files.includes('a.sql.gz'), 'the oldest dump goes first');
  assert.ok(!run.files.some((name) => name.endsWith('.tmp')));
});

for (const kind of ['failed', 'truncated']) {
  test(`the pre-deploy dump stops the deploy on a ${kind} dump and keeps the older dumps`, () => {
    const run = preDeploy(DUMPS[kind], { existing: ['a.sql.gz', 'b.sql.gz', 'c.sql.gz'] });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /::error::The database could not be dumped before the deploy/);
    assert.deepEqual(run.files, ['a.sql.gz', 'b.sql.gz', 'c.sql.gz']);
  });
}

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
    standIn(bin, 'pg_dump', dump);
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

test('the production deploy dumps the database before the cutover and starts the backup service after it', () => {
  const dump = PRODUCTION.indexOf('bash ../scripts/pre-deploy-dump.sh ag-dashboard-db');
  const cutover = PRODUCTION.indexOf('up -d --no-build traefik ||');
  const backups = PRODUCTION.indexOf('up -d --no-deps --force-recreate db-backup');
  assert.ok(dump > 0 && cutover > dump, 'the dump must come before the cutover');
  assert.match(PRODUCTION.slice(dump, dump + 200), /\|\| exit 1/, 'a failed dump must stop the deploy');
  assert.ok(backups > cutover, 'the backup service starts after the cutover');
  assert.match(PRODUCTION.slice(backups, backups + 250), /\|\| echo "::warning::/, 'a backup problem must not fail the deploy');
});

test('no deploy records migrations as applied or deletes the stored certificate on its own', () => {
  assert.doesNotMatch(DEPLOY, /migrate resolve --applied/);
  assert.doesNotMatch(DEPLOY, /rm -f [^\n]*acme\.json/);
});
