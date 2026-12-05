'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { menuIds, documentedSettings, switchProblem, declaresTest, composeDefault, validate, renderMarkdown } = require('./feature-map-check.cjs');

const SPEC = 'ag-extension-dashboard/src/frontend/tests-e2e/visits.spec.ts';
const UNIT = 'ag-extension-dashboard/src/frontend/src/__tests__/visits.test.tsx';
const files = new Set([SPEC, UNIT, 'shared/billing.ts']);
const sources = {
  'shared/billing.ts': 'export const BILLING_ENABLED = false;\n',
  [SPEC]: "test('Visits: the tab counts are the visits on record', async ({ page }) => {});\n",
};

function check(features, { menu = ['visits'], settings = new Map([['ALERTS_ENABLED', 'false'], ['LIVE_FLAG', 'true'], ['OPEN_BY_DEFAULT', 'false']]), compose = 'OPEN_BY_DEFAULT: ${OPEN_BY_DEFAULT:-true}' } = {}) {
  return validate({ features }, {
    menu,
    exists: file => files.has(file),
    settings,
    read: file => sources[file] ?? null,
    compose,
  });
}

const visits = { id: 'visits', name: 'Visits', menuItem: 'visits', status: 'working', evidence: 'Visit counts match the record.', proof: [`${SPEC}::Visits: the tab counts are the visits on record`] };

describe('the feature map check', () => {
  it('passes a sound map', () => {
    assert.deepEqual(check([visits]), []);
  });

  it('fails when a menu item has no entry, so nothing ships unmapped', () => {
    const problems = check([visits], { menu: ['visits', 'billing'] });
    assert.ok(problems.some(p => p.includes('Menu item "billing" has no entry')));
  });

  it('fails a feature marked working that no browser test drives', () => {
    const problems = check([{ ...visits, proof: [UNIT] }]);
    assert.ok(problems.some(p => p.includes('marked working, but names no browser test')));
  });

  it('fails a feature marked working that names a browser spec but no test in it', () => {
    const problems = check([{ ...visits, proof: [SPEC] }]);
    assert.ok(problems.some(p => p.includes('marked working, but names no browser test')));
  });

  it('fails a named test that the spec does not contain', () => {
    const problems = check([{ ...visits, proof: [`${SPEC}::Visits: something nobody tests`] }]);
    assert.ok(problems.some(p => p.includes('has no test titled "Visits: something nobody tests"')));
  });

  it('fails a proof file that does not exist', () => {
    const problems = check([{ ...visits, proof: [SPEC, 'ag-extension-dashboard/src/frontend/tests-e2e/gone.spec.ts'] }]);
    assert.ok(problems.some(p => p.includes('gone.spec.ts does not exist')));
  });

  it('fails a partial or experimental feature with no test at all', () => {
    const problems = check([visits, { id: 'sms', name: 'SMS', status: 'partial', evidence: 'Opens.', proof: [] }]);
    assert.ok(problems.some(p => p.includes('sms: marked partial, but names no test')));
  });

  it('fails an unknown status, a duplicate id and a missing explanation', () => {
    const problems = check([visits, { ...visits, status: 'done', evidence: '' }]);
    assert.ok(problems.some(p => p.includes('status "done"')));
    assert.ok(problems.some(p => p.includes('listed twice')));
    assert.ok(problems.some(p => p.includes('needs a sentence')));
  });

  it('accepts a feature marked off only when its switch really is off', () => {
    const off = { id: 'alerts', name: 'Alerts', status: 'off', evidence: 'Waits for thresholds.', proof: [] };
    assert.deepEqual(check([visits, { ...off, switch: 'ALERTS_ENABLED' }]), []);
    assert.deepEqual(check([visits, { ...off, switch: 'shared/billing.ts#BILLING_ENABLED' }]), []);
    assert.ok(check([visits, off]).some(p => p.includes('names no switch')));
    assert.ok(check([visits, { ...off, switch: 'LIVE_FLAG' }]).some(p => p.includes('does not show LIVE_FLAG=false')));
    assert.ok(check([visits, { ...off, switch: 'NOT_DOCUMENTED' }]).some(p => p.includes('not documented')));
    // Documented as off, but the deployed compose file turns it on.
    assert.ok(check([visits, { ...off, switch: 'OPEN_BY_DEFAULT' }]).some(p => p.includes('defaults OPEN_BY_DEFAULT to "true"')));
  });
});

describe('reading the sources it checks against', () => {
  it('reads menu item ids as navItems.ts declares them', () => {
    const source = "export const NAV_ITEMS = [\n  {\n    id: 'dashboard',\n    label: 'Dashboard',\n  },\n  { label: 'x' },\n  {\n    id: 'visits',\n  },\n];";
    assert.deepEqual(menuIds(source), ['dashboard', 'visits']);
  });

  it('reads documented settings with their example values, ignoring comments', () => {
    const settings = documentedSettings('# A comment\nFARMER_ALERTS_ENABLED=false       # paid SMS\nCLAMD_HOST=\n');
    assert.equal(settings.get('FARMER_ALERTS_ENABLED'), 'false');
    assert.equal(settings.get('CLAMD_HOST'), '');
  });

  it('finds a test by its exact title, in any quote style', () => {
    assert.equal(declaresTest("test('a farmer gets a copy of their data', async () => {})", 'a farmer gets a copy of their data'), true);
    assert.equal(declaresTest('test.describe(`regional manager scoping (2)`, () => {})', 'regional manager scoping (2)'), true);
    assert.equal(declaresTest("test('a farmer gets a copy', async () => {})", 'a farmer'), false);
  });

  it('reads the default the deployed compose file gives a setting', () => {
    assert.equal(composeDefault('      CLAMD_FAIL_OPEN: ${CLAMD_FAIL_OPEN:-true}', 'CLAMD_FAIL_OPEN'), 'true');
    assert.equal(composeDefault('      OTHER: 1', 'CLAMD_FAIL_OPEN'), null);
  });

  it('treats a code constant declared true as on', () => {
    const read = () => 'export const BILLING_ENABLED = true;';
    assert.match(switchProblem('shared/billing.ts#BILLING_ENABLED', { settings: new Map(), read }), /not declared false/);
  });
});

describe('the readable table', () => {
  it('lists working features first and counts each status', () => {
    const table = renderMarkdown({ features: [{ id: 'a', name: 'A', status: 'partial', evidence: 'x', proof: [UNIT] }, visits] });
    assert.match(table, /1 working, 1 partial, 0 experimental, 0 off/);
    assert.ok(table.indexOf('| Visits |') < table.indexOf('| A |'));
  });
});
