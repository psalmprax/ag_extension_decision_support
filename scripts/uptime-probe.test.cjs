'use strict';

// Runs the uptime workflow's own probe step against a stand-in curl, so the outage issue's
// wording is checked for each way a request can fail.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stepScript } = require('./workflow-step.cjs');

const WRITE_OUT = '%{http_code} %{exitcode} %{time_connect} %{time_appconnect}';

/**
 * Runs the probe; the stand-in curl prints `answer.out` and exits with `answer.exit`, but only
 * when it is asked for the write-out fields the probe reads, in that order, with a time limit.
 */
function probe(answer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uptime-'));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'curl'), [
      '#!/bin/bash',
      `[[ " $* " == *" -w ${WRITE_OUT} "* && " $* " == *" --max-time 20 "* ]] || { echo "unexpected curl call: $*" >&2; exit 99; }`,
      `printf '%s' '${answer.out}'`,
      `exit ${answer.exit}`,
      '',
    ].join('\n'), { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const output = path.join(dir, 'out');
    fs.writeFileSync(path.join(dir, 'probe.sh'), stepScript('uptime.yml', 'Probe the API and the app'));
    const result = spawnSync('bash', ['-e', path.join(dir, 'probe.sh')], {
      env: { PATH: `${bin}:/usr/bin:/bin`, SITE: 'https://example.invalid', GITHUB_OUTPUT: output },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /unexpected curl call/);
    return fs.readFileSync(output, 'utf8').trim();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a site that answers has no problems', () => {
  assert.equal(probe({ out: '200 0 0.031 0.090', exit: 0 }), 'problems=');
});

test('an error status is reported as such', () => {
  assert.equal(probe({ out: '502 0 0.031 0.090', exit: 0 }), 'problems=/api/health (HTTP 502) /login (HTTP 502)');
});

test('says where a request with no answer stopped', () => {
  const cases = [
    [{ out: '000 28 0.000000 0.000000', exit: 28 }, 'no connection within 20 s'],
    [{ out: '000 28 0.041000 0.000000', exit: 28 }, 'connected, but the TLS handshake did not finish within 20 s'],
    [{ out: '000 28 0.041000 0.120000', exit: 28 }, 'connected, but no response within 20 s'],
    [{ out: '000 7 0.000000 0.000000', exit: 7 }, 'the connection was refused'],
    [{ out: '000 6 0.000000 0.000000', exit: 6 }, 'the name did not resolve'],
    [{ out: '000 35 0.041000 0.000000', exit: 35 }, 'curl exit 35'],
  ];
  for (const [answer, why] of cases) {
    assert.equal(probe(answer), `problems=/api/health (no answer: ${why}) /login (no answer: ${why})`);
  }
});

test('a curl that prints nothing still counts as no answer', () => {
  assert.equal(probe({ out: '', exit: 2 }), 'problems=/api/health (no answer: curl exit unknown) /login (no answer: curl exit unknown)');
});
