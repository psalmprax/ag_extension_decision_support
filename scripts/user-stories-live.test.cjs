'use strict';

// The live user-story workflow runs a seed from the dispatched branch inside the site's backend,
// so a production run must come from the reviewed master branch.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { stepScript } = require('./workflow-step.cjs');

function checkTarget(target, ref) {
  const result = spawnSync('bash', ['-e', '-c', stepScript('user-stories-live.yml', 'Check the target')], {
    env: { PATH: '/usr/bin:/bin', TARGET: target, REF: ref }, encoding: 'utf8',
  });
  return { status: result.status, out: result.stdout + result.stderr };
}

test('a production run must come from master', () => {
  assert.equal(checkTarget('production', 'refs/heads/master').status, 0);
  const branch = checkTarget('production', 'refs/heads/some-branch');
  assert.equal(branch.status, 1);
  assert.match(branch.out, /Production runs only from master/);
});

test('a stage run may come from any branch, and an unknown target is refused', () => {
  assert.equal(checkTarget('stage', 'refs/heads/some-branch').status, 0);
  assert.equal(checkTarget('elsewhere', 'refs/heads/master').status, 1);
});
