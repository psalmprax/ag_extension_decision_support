#!/usr/bin/env node
/**
 * Shipped-migration guard: a migration that a database has already applied must never change.
 *
 * Prisma's `migrate deploy` applies only migrations it has not recorded, and does not re-check the
 * ones it has, so an edited migration silently leaves every database that ran the old text different
 * from every database that runs the new one (20261214100000_knowledge_content_origin was edited after
 * stage applied it; production then applied the edited text). A change to a shipped migration goes in
 * a new migration instead.
 *
 * Two checks:
 *  - against refs: each migration.sql at a given ref (master, a pull request's base branch) must be at
 *    HEAD with identical bytes;
 *  - --history (for pushes to stage and master, which deploy): no commit on HEAD's first-parent line
 *    since this guard was added may change or remove an existing migration.sql. Unlike comparing with
 *    the previous push, this still fails on the next push, and when a run is cancelled. An edit a
 *    person has reviewed (a revert, say) is listed in scripts/migrations-immutable-acknowledged.json
 *    as { migration, blob, reason }: the migration's name and the blob id it was changed to (from
 *    `git rev-parse <commit>:<path>`), so it holds on stage and on the master merge that brings it.
 *    A migration added and then edited before it was pushed is still flagged: squash the two first.
 *
 * Usage: node scripts/migrations-immutable-check.cjs [--history] [ref ...]
 *   (default refs: origin/master origin/stage; --history needs the branch's history, not a shallow clone)
 * A ref that does not resolve is skipped with a note; if none resolves and --history is not given,
 * nothing was checked and the check fails.
 * Exit codes: 0 clean, 1 a shipped migration changed or disappeared, or nothing could be checked.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

const MIGRATIONS = 'ag-extension-dashboard/src/backend/prisma/migrations';
const GUARD = 'scripts/migrations-immutable-check.cjs';
const ACKNOWLEDGED = 'scripts/migrations-immutable-acknowledged.json';

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
}

function resolves(ref) {
  if (!ref || /^0+$/.test(ref)) return false;
  try {
    git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

const isMigrationFile = file => file.startsWith(`${MIGRATIONS}/`) && file.endsWith('/migration.sql');
const migrationName = file => file.slice(MIGRATIONS.length + 1).replace(/\/migration\.sql$/, '');

/** migration.sql path -> blob id, at a ref. */
function migrationBlobs(ref) {
  const blobs = new Map();
  for (const line of git(['ls-tree', '-r', ref, '--', MIGRATIONS]).split('\n')) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (match && isMigrationFile(match[2])) blobs.set(match[2], match[1]);
  }
  return blobs;
}

function compareWithRefs(refs) {
  const head = migrationBlobs('HEAD');
  const problems = [];
  const checked = [];
  for (const ref of refs) {
    if (!resolves(ref)) {
      console.log(`Skipped ${ref || '(empty ref)'}: not a commit here.`);
      continue;
    }
    checked.push(ref);
    for (const [file, blob] of migrationBlobs(ref)) {
      if (!head.has(file)) problems.push(`${migrationName(file)}: removed, but ${ref} has it`);
      else if (head.get(file) !== blob) problems.push(`${migrationName(file)}: changed since ${ref}`);
    }
  }
  return { problems, checked };
}

/** "<migration name> <blob id>" for each acknowledged edit. */
function acknowledgedEdits() {
  if (!fs.existsSync(ACKNOWLEDGED)) return new Set();
  const entries = JSON.parse(fs.readFileSync(ACKNOWLEDGED, 'utf8'));
  return new Set(entries.map(entry => `${entry.migration} ${entry.blob}`));
}

function checkHistory() {
  // The commit on HEAD's own line (first parents) that brought the guard in: for a branch merged in,
  // the merge, not the topic branch's commit, so mainline edits from before the guard are not counted.
  const added = git(['log', '--first-parent', '--diff-merges=first-parent', '--diff-filter=A', '-s', '--format=%H', '--', GUARD])
    .split('\n').filter(Boolean);
  if (!added.length) return { problems: [], checked: false, error: `cannot find the commit that added ${GUARD}; this check needs the branch's history` };
  const since = added[added.length - 1];
  // That commit is checked too: an edit made alongside the guard counts.
  const before = git(['rev-list', '--max-count=1', '--skip=1', '--first-parent', since]);
  const acknowledged = acknowledgedEdits();
  const problems = [];
  for (const commit of git(['rev-list', '--first-parent', before ? `${before}..HEAD` : 'HEAD']).split('\n').filter(Boolean)) {
    const parent = git(['rev-list', '--max-count=1', '--skip=1', '--first-parent', commit]);
    if (!parent) continue;
    // Raw lines: ":<old mode> <new mode> <old blob> <new blob> <status>\t<path>".
    for (const line of git(['diff-tree', '-r', '--no-commit-id', '--no-abbrev', '--raw', parent, commit, '--', MIGRATIONS]).split('\n')) {
      const match = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) ([A-Z])\d*\t(.+)$/.exec(line);
      if (!match || !isMigrationFile(match[3])) continue;
      const [, blob, status, file] = match;
      const name = migrationName(file);
      if (status === 'M' && !acknowledged.has(`${name} ${blob}`)) problems.push(`${name}: changed by ${commit.slice(0, 8)} (to blob ${blob})`);
      if (status === 'D') problems.push(`${name}: removed by ${commit.slice(0, 8)}`);
    }
  }
  return { problems, checked: true, since };
}

function main(argv) {
  const history = argv.includes('--history');
  const given = argv.filter(arg => arg !== '--history');
  const refs = given.length ? given : ['origin/master', 'origin/stage'];
  const byRefs = compareWithRefs(refs);
  const byHistory = history ? checkHistory() : null;
  if (byHistory?.error) {
    console.error(`The history check could not run: ${byHistory.error}.`);
    return 1;
  }
  const problems = [...new Set([...byRefs.problems, ...(byHistory?.problems ?? [])])];
  if (problems.length) {
    console.error('A migration that has already run somewhere was changed or removed:');
    for (const problem of problems) console.error(`  ${problem}`);
    console.error('Leave shipped migrations as they are and make the change in a new migration.');
    return 1;
  }
  if (!byRefs.checked.length && !byHistory?.checked) {
    console.error('Nothing was checked: none of the refs is a commit here.');
    return 1;
  }
  const what = [
    byRefs.checked.length && `compared with ${byRefs.checked.join(', ')}`,
    byHistory?.checked && `no edits since ${byHistory.since.slice(0, 8)}`,
  ].filter(Boolean);
  console.log(`Shipped migrations unchanged (${what.join('; ')}).`);
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { main, MIGRATIONS, GUARD, ACKNOWLEDGED };
