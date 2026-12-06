/**
 * A pull request from stage skips its copies of CI jobs only where the "Stage push checks passed"
 * gate (ci-cd.yml) runs instead: that is, only for pull requests into ci-cd.yml's pull_request
 * branches. A workflow that runs for pull requests into other branches too must limit its skip to
 * those branches, or a pull request from stage into another branch would skip with no gate.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WORKFLOWS = path.join(__dirname, '..', '.github', 'workflows');
const SKIP = "github.head_ref != 'stage'";

/** The base branches a workflow runs pull requests for: a list, or null for any branch. */
function pullRequestBranches(text) {
  const trigger = text.match(/^ {2}pull_request:[^\n]*\n((?: {4,}[^\n]*\n)*)/m);
  if (!trigger) return [];
  const branches = trigger[1].match(/^ {4}branches:\s*\[([^\]]*)\]/m);
  return branches ? branches[1].split(',').map(name => name.trim().replace(/['"]/g, '')).filter(Boolean) : null;
}

/** The base branches a job's skip is limited to, from `contains(fromJSON('[…]'), github.base_ref)`. */
function skipLimitedTo(condition) {
  const limit = condition.match(/contains\(fromJSON\('(\[[^\]]*\])'\), github\.base_ref\)/);
  return limit ? JSON.parse(limit[1]) : null;
}

function skipConditions(text) {
  return [...text.matchAll(/^ {4}if: ([^\n]*)$/gm)].map(match => match[1]).filter(condition => condition.includes(SKIP));
}

test('every pull request from stage that skips CI jobs is covered by the stage gate', () => {
  const gateBranches = pullRequestBranches(fs.readFileSync(path.join(WORKFLOWS, 'ci-cd.yml'), 'utf8'));
  assert.ok(Array.isArray(gateBranches) && gateBranches.length > 0, 'ci-cd.yml runs pull requests for named branches');
  for (const file of fs.readdirSync(WORKFLOWS).filter(name => name.endsWith('.yml'))) {
    const text = fs.readFileSync(path.join(WORKFLOWS, file), 'utf8');
    const runsFor = pullRequestBranches(text);
    for (const condition of skipConditions(text)) {
      const skipsFor = skipLimitedTo(condition) ?? runsFor;
      assert.ok(skipsFor !== null, `${file}: runs for pull requests into any branch, so its stage skip must be limited to ${JSON.stringify(gateBranches)}`);
      const uncovered = skipsFor.filter(branch => !gateBranches.includes(branch));
      assert.deepEqual(uncovered, [], `${file}: skips for pull requests into branches the gate does not run for`);
    }
  }
});

test('the check reads triggers and limits as written', () => {
  assert.deepEqual(pullRequestBranches('on:\n  pull_request:\n    branches: [stage, master]\n  push:\n'), ['stage', 'master']);
  assert.equal(pullRequestBranches('on:\n  pull_request:\n  push:\n    branches: [stage]\n'), null);
  assert.deepEqual(pullRequestBranches('on:\n  push:\n    branches: [stage]\n'), []);
  assert.deepEqual(skipLimitedTo(`a || !contains(fromJSON('["stage","master"]'), github.base_ref)`), ['stage', 'master']);
  assert.equal(skipLimitedTo('a || b'), null);
});
