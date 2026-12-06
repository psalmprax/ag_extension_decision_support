/**
 * Backend tests in CI run through `npm test`, never `npx jest` directly: its pretest copies the
 * shared API into src/shared-api (git-ignored), and without it any test that reaches
 * '@/shared-api/…' cannot load. A Real-backend E2E step once failed this way.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WORKFLOWS = path.join(__dirname, '..', '.github', 'workflows');

/** Each `run:` command of each step, with the step's working directory. */
function runSteps(text) {
  const steps = [];
  let directory = '';
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*- (name|uses|run):/.test(line)) directory = '';
    const dir = line.match(/^\s*working-directory:\s*(.+)$/);
    if (dir) directory = dir[1].trim();
    const run = line.match(/^(\s*)(?:- )?run:\s*(.*)$/);
    if (!run) continue;
    let command = run[2];
    if (command === '|' || command === '>') {
      const indent = run[1].length;
      command = '';
      while (i + 1 < lines.length && (lines[i + 1].trim() === '' || lines[i + 1].search(/\S/) > indent)) command += `${lines[++i]}\n`;
    }
    steps.push({ directory, command });
  }
  return steps;
}

function directJestInBackend(text) {
  return runSteps(text).filter(({ directory, command }) =>
    /\bnpx jest\b/.test(command) && (directory.endsWith('src/backend') || /cd [^\n;&]*src\/backend/.test(command)));
}

test('no workflow runs the backend tests with npx jest directly', () => {
  for (const file of fs.readdirSync(WORKFLOWS).filter(name => name.endsWith('.yml'))) {
    const offenders = directJestInBackend(fs.readFileSync(path.join(WORKFLOWS, file), 'utf8'));
    assert.deepEqual(offenders.map(step => step.command.trim()), [], `${file}: use npm test -- <path> so the shared API is copied first`);
  }
});

test('the check finds a direct call, on one line or in a block', () => {
  const oneLine = '      - name: a\n        working-directory: ag-extension-dashboard/src/backend\n        run: X=1 npx jest src/a.test.ts\n';
  const block = '      - name: b\n        run: |\n          cd ag-extension-dashboard/src/backend\n          npx jest src/b.test.ts\n';
  const fine = '      - name: c\n        working-directory: ag-extension-dashboard/src/backend\n        run: X=1 npm test -- src/c.test.ts\n';
  assert.equal(directJestInBackend(oneLine).length, 1);
  assert.equal(directJestInBackend(block).length, 1);
  assert.equal(directJestInBackend(fine).length, 0);
});
