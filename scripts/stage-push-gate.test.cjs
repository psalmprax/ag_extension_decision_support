const test = require('node:test');
const assert = require('node:assert/strict');
const { verdict, STAGE_PUSH_WORKFLOWS } = require('./stage-push-gate.cjs');

const run = (path, over = {}) => ({
  path, event: 'push', head_branch: 'stage', status: 'completed', conclusion: 'success', run_number: 10, created_at: '2026-12-06T08:00:00Z', ...over,
});
const allPassed = () => STAGE_PUSH_WORKFLOWS.map(path => run(path));

test('passes once every stage push run on the commit has passed', () => {
  assert.deepEqual(verdict(allPassed()), { state: 'passed', failed: [], waiting: [] });
});

test('fails as soon as one push run failed, even while others are still going', () => {
  const runs = allPassed();
  runs[0] = run(STAGE_PUSH_WORKFLOWS[0], { conclusion: 'failure' });
  runs[1] = run(STAGE_PUSH_WORKFLOWS[1], { status: 'in_progress', conclusion: null });
  const result = verdict(runs);
  assert.equal(result.state, 'failed');
  assert.deepEqual(result.failed, [`${STAGE_PUSH_WORKFLOWS[0]} (failure)`]);
});

test('counts a cancelled or skipped push run as not passed', () => {
  const runs = allPassed();
  runs[2] = run(STAGE_PUSH_WORKFLOWS[2], { conclusion: 'cancelled' });
  assert.equal(verdict(runs).state, 'failed');
});

test('waits for a push run that has not started or not finished', () => {
  const runs = allPassed().slice(1);
  runs[0] = run(STAGE_PUSH_WORKFLOWS[1], { status: 'queued', conclusion: null });
  const result = verdict(runs);
  assert.equal(result.state, 'waiting');
  assert.deepEqual(result.waiting, [STAGE_PUSH_WORKFLOWS[0], STAGE_PUSH_WORKFLOWS[1]]);
});

test('ignores pull-request runs, whose skipped jobs prove nothing', () => {
  const runs = allPassed().map(r => ({ ...r, event: 'pull_request' }));
  assert.equal(verdict(runs).state, 'waiting');
});

test('judges a workflow by its newest run, so a passing re-run counts and an older pass does not hide a newer failure', () => {
  const path = STAGE_PUSH_WORKFLOWS[0];
  const rest = allPassed().slice(1);
  assert.equal(verdict([run(path, { run_number: 9, conclusion: 'failure' }), run(path, { run_number: 11 }), ...rest]).state, 'passed');
  assert.equal(verdict([run(path, { run_number: 12, conclusion: 'failure' }), run(path, { run_number: 11 }), ...rest]).state, 'failed');
});

test('counts only stage\'s runs when the same commit was also pushed to another branch', () => {
  const elsewhere = allPassed().map(r => ({ ...r, head_branch: 'feature/copy', run_number: 20 }));
  // Another branch's passing runs neither stand in for stage's nor hide stage's failure.
  assert.equal(verdict(elsewhere).state, 'waiting');
  const stageFailed = allPassed();
  stageFailed[0] = run(STAGE_PUSH_WORKFLOWS[0], { conclusion: 'failure' });
  assert.equal(verdict([...elsewhere, ...stageFailed]).state, 'failed');
});
