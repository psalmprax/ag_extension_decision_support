const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, 'migrations-immutable-check.cjs');
const DIR = 'ag-extension-dashboard/src/backend/prisma/migrations';

/** A throwaway repository with two migrations committed on a branch named "shipped". */
function repoWithShippedMigrations() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migrations-immutable-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  for (const name of ['20260101000000_first', '20260102000000_second']) {
    fs.mkdirSync(path.join(root, DIR, name), { recursive: true });
    fs.writeFileSync(path.join(root, DIR, name, 'migration.sql'), `-- ${name}\nSELECT 1;\n`);
  }
  git('add', '.');
  git('commit', '-q', '-m', 'migrations');
  git('branch', 'shipped');
  return { root, git };
}

function run(root, ...refs) {
  return spawnSync('node', [SCRIPT, ...refs], { cwd: root, encoding: 'utf8' });
}

test('passes when shipped migrations are untouched and a new one is added', () => {
  const { root, git } = repoWithShippedMigrations();
  fs.mkdirSync(path.join(root, DIR, '20260103000000_third'));
  fs.writeFileSync(path.join(root, DIR, '20260103000000_third', 'migration.sql'), 'SELECT 3;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'third');
  const result = run(root, 'shipped');
  assert.strictEqual(result.status, 0, result.stderr);
});

test('fails when a shipped migration is edited, naming it', () => {
  const { root, git } = repoWithShippedMigrations();
  fs.appendFileSync(path.join(root, DIR, '20260102000000_second', 'migration.sql'), 'SELECT 2;\n');
  git('commit', '-q', '-am', 'edit');
  const result = run(root, 'shipped');
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /20260102000000_second: changed since shipped/);
});

test('fails when a shipped migration is removed', () => {
  const { root, git } = repoWithShippedMigrations();
  git('rm', '-q', '-r', `${DIR}/20260101000000_first`);
  git('commit', '-q', '-m', 'remove');
  const result = run(root, 'shipped');
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /20260101000000_first: removed/);
});

test('skips a ref that is not a commit, such as a new branch\'s all-zero "before"', () => {
  const { root } = repoWithShippedMigrations();
  const result = run(root, '0000000000000000000000000000000000000000', 'shipped');
  assert.strictEqual(result.status, 0, result.stderr);
  assert.match(result.stdout, /Skipped 0+/);
});

test('fails when no ref could be checked at all', () => {
  const { root } = repoWithShippedMigrations();
  const result = run(root, 'no-such-ref');
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /Nothing was checked/);
});

/** The same repository, after the commit that adds the guard (history is checked from there on). */
function repoWithGuard() {
  const repo = repoWithShippedMigrations();
  fs.mkdirSync(path.join(repo.root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(repo.root, 'scripts', 'migrations-immutable-check.cjs'), '// guard\n');
  repo.git('add', '.');
  repo.git('commit', '-q', '-m', 'add the guard');
  return repo;
}

test('history: an edit to a migration after the guard fails, even once a later commit follows it', () => {
  const { root, git } = repoWithGuard();
  fs.appendFileSync(path.join(root, DIR, '20260101000000_first', 'migration.sql'), 'SELECT 9;\n');
  git('commit', '-q', '-am', 'edit a shipped migration');
  fs.writeFileSync(path.join(root, 'README'), 'later work\n');
  git('add', '.');
  git('commit', '-q', '-m', 'a later push');
  const result = run(root, '--history', 'HEAD');
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /20260101000000_first: changed by [0-9a-f]{8}/);
});

test('history: new migrations are fine, and edits before the guard was added are not counted', () => {
  const { root, git } = repoWithShippedMigrations();
  fs.appendFileSync(path.join(root, DIR, '20260101000000_first', 'migration.sql'), 'SELECT 9;\n');
  git('commit', '-q', '-am', 'an old edit, before the guard');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'migrations-immutable-check.cjs'), '// guard\n');
  fs.mkdirSync(path.join(root, DIR, '20260103000000_third'));
  fs.writeFileSync(path.join(root, DIR, '20260103000000_third', 'migration.sql'), 'SELECT 3;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'guard and a new migration');
  const result = run(root, '--history', 'HEAD');
  assert.strictEqual(result.status, 0, result.stderr);
});

test('history: an edit a person acknowledged (migration and new blob, with a reason) is let through', () => {
  const { root, git } = repoWithGuard();
  fs.appendFileSync(path.join(root, DIR, '20260101000000_first', 'migration.sql'), 'SELECT 9;\n');
  git('commit', '-q', '-am', 'edit');
  const blob = git('rev-parse', `HEAD:${DIR}/20260101000000_first/migration.sql`).trim();
  fs.writeFileSync(path.join(root, 'scripts', 'migrations-immutable-acknowledged.json'),
    JSON.stringify([{ migration: '20260101000000_first', blob, reason: 'reverted before any database ran it' }]));
  git('add', '.');
  git('commit', '-q', '-m', 'acknowledge');
  const result = run(root, '--history', 'HEAD');
  assert.strictEqual(result.status, 0, result.stderr);
});

test('history: an edit made in the commit that adds the guard counts', () => {
  const { root, git } = repoWithShippedMigrations();
  fs.appendFileSync(path.join(root, DIR, '20260101000000_first', 'migration.sql'), 'SELECT 9;\n');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'migrations-immutable-check.cjs'), '// guard\n');
  git('add', '.');
  git('commit', '-q', '-m', 'guard, and an edit to a shipped migration');
  const result = run(root, '--history', 'HEAD');
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /20260101000000_first: changed by [0-9a-f]{8}/);
});

test('history: when the guard comes in by a merge, mainline edits from before the merge are not counted', () => {
  const { root, git } = repoWithShippedMigrations();
  const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
  // The guard is written on a topic branch, early.
  git('checkout', '-q', '-b', 'topic');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'migrations-immutable-check.cjs'), '// guard\n');
  git('add', '.');
  git('commit', '-q', '-m', 'guard, on a topic branch');
  // Meanwhile the main line edits a migration: before the guard reached it.
  git('checkout', '-q', main);
  fs.appendFileSync(path.join(root, DIR, '20260102000000_second', 'migration.sql'), 'SELECT 8;\n');
  git('commit', '-q', '-am', 'an old edit on the main line');
  git('merge', '-q', '--no-ff', '-m', 'bring in the guard', 'topic');
  assert.strictEqual(run(root, '--history', 'HEAD').status, 0);
  // After the merge, an edit counts.
  fs.appendFileSync(path.join(root, DIR, '20260101000000_first', 'migration.sql'), 'SELECT 9;\n');
  git('commit', '-q', '-am', 'an edit after the guard');
  const result = run(root, '--history', 'HEAD');
  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /20260101000000_first: changed by/);
  assert.doesNotMatch(result.stderr, /20260102000000_second/);
});
