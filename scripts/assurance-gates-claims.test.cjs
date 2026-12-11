// Gate G (ag-extension-dashboard/scripts/assurance-gates.cjs) fails a doc that says a route
// "returns 501" while none does. These cases pin which wording counts as that claim.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'ag-extension-dashboard', 'scripts', 'assurance-gates.cjs'), 'utf8');
const literal = source.match(/const claims501 = (\/.*\/i);/);
assert.ok(literal, 'assurance-gates.cjs defines claims501 as one regular expression literal');
// eslint-disable-next-line no-new-func
const claims501 = new Function(`return ${literal[1]}`)();

test('present-tense claims that a route answers 501 are caught', () => {
  for (const line of [
    'The routes return 501 in production',
    'Its API responds with HTTP 501',
    'answers a 501 Not Implemented',
    'Tenant pillar routes are specification prototypes (501 in production).',
    'The endpoint gives a 501',
  ]) assert.ok(claims501.test(line), line);
});

test('history and unrelated numbers pass', () => {
  for (const line of [
    'Its API routes and service were removed (they only ever answered 501).',
    'routes that answered 501 in production were removed',
    'returned 501 Not Implemented until they were removed',
    'the dashboard listens on port 7501',
    'there are 501 extension officers in the region',
  ]) assert.ok(!claims501.test(line), line);
});
