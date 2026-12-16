'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { needsAttention, report, answeredByApp, whyRefused, refusedBody } = require('./error-watch.cjs');
const { spawnSync } = require('node:child_process');
const { stepScript } = require('./workflow-step.cjs');

const failure = (over) => ({ kind: 'server', method: 'GET', route: '/api/x', status: 404, count: 1, ...over });

test('a single server error is worth an alert', () => {
  assert.equal(needsAttention(failure({ status: 500 })), true);
});

test('client errors alert only when one route keeps failing', () => {
  assert.equal(needsAttention(failure({ status: 404, count: 4 })), false);
  assert.equal(needsAttention(failure({ status: 404, count: 5 })), true);
});

test('browser errors alert from the third time', () => {
  assert.equal(needsAttention(failure({ kind: 'browser', method: 'PROMISE', status: 0, count: 2 })), false);
  assert.equal(needsAttention(failure({ kind: 'browser', method: 'PROMISE', status: 0, count: 3 })), true);
});

test('the report lists flagged failures, most frequent first, with table-safe text', () => {
  const { alert, body } = report({
    hours: 1,
    generatedAt: '2026-11-27T21:00:00Z',
    failures: [
      failure({ route: '/api/upload/file/:id', status: 404, count: 6, sample: 'File not found' }),
      failure({ method: 'POST', route: '/api/visits/:id/synthesize', status: 503, count: 1, sample: 'a | b' }),
      failure({ route: '/api/quiet', count: 2 }),
    ],
  });
  assert.equal(alert, true);
  assert.ok(body.indexOf('/api/upload/file/:id') < body.indexOf('/api/visits/:id/synthesize'));
  assert.ok(!body.includes('/api/quiet'));
  assert.ok(body.includes('a \\| b'));
});

test('nothing over the limits means no alert, and the CLI writes it to the output file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'error-watch-'));
  try {
    const output = path.join(dir, 'out');
    execFileSync(process.execPath, [path.join(__dirname, 'error-watch.cjs'), output, path.join(dir, 'body.md')], {
      input: JSON.stringify({ failures: [failure({ count: 1 })] }),
    });
    assert.equal(fs.readFileSync(output, 'utf8'), 'alert=false\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const APP_403 = JSON.stringify({ success: false, error: 'Forbidden' });
const APP_404 = JSON.stringify({ success: false, error: 'Not found' });
const PROXY_403 = '<html><head><title>403 Forbidden</title></head><body>Forbidden</body></html>';

test('a refused check says what refused it, and never describes the secret', () => {
  assert.equal(answeredByApp(APP_403), true);
  assert.equal(answeredByApp(PROXY_403), false);
  assert.equal(answeredByApp(JSON.stringify({ message: 'Forbidden' })), false, 'a proxy can answer in JSON too');
  assert.equal(answeredByApp('null'), false);
  assert.equal(answeredByApp(''), false);
  assert.match(whyRefused(404, true), /server has no MONITORING_TOKEN/);
  const mismatch = whyRefused(403, true);
  assert.match(mismatch, /production environment has its own MONITORING_TOKEN/);
  assert.match(mismatch, /shorter than 16 characters/);
  assert.match(mismatch, /openssl rand -hex 32/);
  assert.match(whyRefused(403, false), /did not come from the app/);
  assert.match(refusedBody(403, true, '2026-12-12 01:17 UTC'), /answered HTTP 403 at 2026-12-12 01:17 UTC/);
});

/**
 * Runs error-watch.yml's own read step. The stand-in curl writes `body` to the -o file and
 * prints `code`; `code` 000 means nothing answered.
 */
function readStep({ code, body = '', token = 'abcdefghijklmnop$secretpart' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'error-watch-step-'));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(dir, 'answer'), body);
    fs.writeFileSync(path.join(bin, 'curl'), [
      '#!/bin/bash',
      'out=""; while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done',
      `[ -n "$out" ] && cp '${path.join(dir, 'answer')}' "$out"`,
      `printf '%s' '${code}'`,
      code === '000' ? 'exit 28' : 'exit 0',
      '',
    ].join('\n'), { mode: 0o755 });
    fs.cpSync(__dirname, path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'read.sh'), stepScript('error-watch.yml', 'Read the failures since the last check'));
    const output = path.join(dir, 'out');
    const result = spawnSync('bash', ['-e', path.join(dir, 'read.sh')], {
      cwd: dir,
      env: { PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, SITE: 'https://example.invalid', GITHUB_OUTPUT: output, MONITORING_TOKEN: token },
      encoding: 'utf8',
    });
    const issue = fs.existsSync(path.join(dir, 'monitoring.md')) ? fs.readFileSync(path.join(dir, 'monitoring.md'), 'utf8') : '';
    const outputs = Object.fromEntries((fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '').trim().split('\n').filter(Boolean).map((line) => line.split('=')));
    return { status: result.status, log: result.stdout + result.stderr, outputs, issue };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("the workflow's read step opens the monitoring issue only for a refused summary", () => {
  const appRefused = readStep({ code: '403', body: APP_403 });
  assert.deepEqual(appRefused.outputs, { skip: 'true', refused: 'true' });
  assert.match(appRefused.issue, /differs from the repository secret/);

  const proxyRefused = readStep({ code: '403', body: PROXY_403 });
  assert.equal(proxyRefused.outputs.refused, 'true');
  assert.match(proxyRefused.issue, /did not come from the app/);

  assert.match(readStep({ code: '404', body: APP_404 }).issue, /server has no MONITORING_TOKEN/);

  for (const code of ['000', '502', '429']) {
    const passing = readStep({ code, body: 'Bad gateway' });
    assert.equal(passing.status, 1, `HTTP ${code} must fail visibly when monitoring cannot read the summary`);
    assert.deepEqual(passing.outputs, {});
    assert.match(passing.log, /errors were not checked/);
    assert.equal(passing.issue, '');
  }

  const read = readStep({ code: '200', body: JSON.stringify({ success: true, failures: [] }) });
  assert.deepEqual(read.outputs, { refused: 'false', alert: 'false' });

  const missingToken = readStep({ code: '403', body: APP_403, token: '' });
  assert.equal(missingToken.status, 1);
  assert.deepEqual(missingToken.outputs, {});
  assert.equal(missingToken.issue, '');
  assert.match(missingToken.log, /MONITORING_TOKEN is not set/);
  assert.equal(read.status, 0);
  assert.equal(appRefused.status, 0);

  for (const run of [appRefused, proxyRefused]) {
    assert.doesNotMatch(run.log + run.issue, /secretpart/);
  }
});

test('no workflow appends a second 000 to the status curl already prints when nothing answers', () => {
  const dir = path.join(__dirname, '..', '.github', 'workflows');
  for (const file of fs.readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    // `code=$(curl -w '%{http_code}' ... || echo 000)` reads 000000 on a timeout; use `) || code=000`.
    assert.doesNotMatch(text, /\|\|\s*echo\s*"?000"?\s*\)/, `${file} doubles curl's 000`);
  }
});
