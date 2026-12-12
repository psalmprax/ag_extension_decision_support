'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, 'set-env-value.sh');
const WORKFLOWS = path.join(__dirname, '..', '.github', 'workflows');

/** Runs the script on an .env holding `envText`, with `value` on standard input. */
function write(name, value, envText = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'set-env-'));
  try {
    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, envText, { mode: 0o600 });
    const result = spawnSync('bash', [SCRIPT, envFile, name], { input: value, encoding: 'utf8' });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, env: fs.readFileSync(envFile, 'utf8') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const composeAvailable = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;

/** The value Docker Compose hands a service for T, reading the given .env text (null when it cannot load the file). */
function composeReads(envText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-env-'));
  try {
    fs.writeFileSync(path.join(dir, '.env'), envText);
    fs.writeFileSync(path.join(dir, 'docker-compose.yml'),
      'services:\n  b:\n    image: alpine\n    environment:\n      T: ${T:-}\n');
    const result = spawnSync('docker', ['compose', 'config', '--format', 'json'], { cwd: dir, encoding: 'utf8' });
    if (result.status !== 0) return null;
    // `config` prints a literal "$" as "$$" so its output stays a valid compose file.
    return JSON.parse(result.stdout).services.b.environment.T.replaceAll('$$', '$');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('writes a plain value exactly as before, replacing the old line and keeping the others', () => {
  const out = write('API_KEY', 'sk-abc_123=xyz', 'A=1\nAPI_KEY=old\nB=2\n');
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.env, 'A=1\nB=2\nAPI_KEY=sk-abc_123=xyz\n');
  assert.equal(out.stdout, '');
});

test('replaces a value written in quotes by an earlier deploy', () => {
  const out = write('T', 'plain', "T='old$value'\n");
  assert.equal(out.env, 'T=plain\n');
});

const DAMAGED = [
  ['a dollar sign', 'abcdefghij$klmnop123'],
  ['a variable reference', 'ab${HOME}cd'],
  ['a space before a hash', 'abcdefghij klmnop #x'],
  ['a leading space', ' abcdef'],
  ['a trailing space', 'abcdef '],
  ['a leading double quote', '"abcdef'],
];

for (const [what, value] of DAMAGED) {
  test(`quotes a value with ${what}, so Compose reads it whole`, { skip: !composeAvailable && !process.env.CI && 'docker compose is not installed here' }, () => {
    assert.notEqual(composeReads(`T=${value}\n`), value, 'Compose should damage this value when it is written unquoted');
    const out = write('T', value);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.env, `T='${value}'\n`);
    assert.match(out.stdout, /Quoted T in \.env/);
    assert.equal(composeReads(out.env), value);
  });
}

test('never prints the value it writes', () => {
  const out = write('T', 'secret$value');
  assert.doesNotMatch(out.stdout + out.stderr, /secret/);
});

test('warns, and writes as before, when a value Compose changes also holds a single quote', () => {
  const out = write('T', "ab$c'd");
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.env, "T=ab$c'd\n");
  assert.match(out.stdout, /::warning::T holds characters Docker Compose changes and a single quote/);
});

test('never changes how Compose reads an encryption key, and says why', () => {
  const out = write('CREDENTIAL_ENCRYPTION_KEY', 'abcdefgh$ijklmnop');
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.env, 'CREDENTIAL_ENCRYPTION_KEY=abcdefgh$ijklmnop\n');
  assert.match(out.stdout, /::warning::CREDENTIAL_ENCRYPTION_KEY .* encrypted so far unreadable/);
});

test('warns about a value with a line break', () => {
  const out = write('T', 'line one\nline two');
  assert.match(out.stdout, /::warning::T holds a line break/);
});

test('refuses a name that is not a variable name', () => {
  for (const name of ['1ABC', 'A-B', 'A=B', 'A;rm', '']) {
    const out = write(name, 'x', 'KEEP=1\n');
    assert.notEqual(out.status, 0, `accepted ${JSON.stringify(name)}`);
    assert.equal(out.env, 'KEEP=1\n');
  }
});

test('the production and stage deploys write .env values with this script', () => {
  const callers = { 'deploy-all.yml': '../scripts/set-env-value.sh .env "$var"', 'deploy-stage.yml': 'scripts/set-env-value.sh ag-extension-dashboard/.env "$var"' };
  for (const [file, call] of Object.entries(callers)) {
    const text = fs.readFileSync(path.join(WORKFLOWS, file), 'utf8');
    assert.ok(text.includes(`printf '%s' "$val" | bash ${call} || exit 1`), `${file} does not write .env values with set-env-value.sh`);
    assert.doesNotMatch(text, /printf '%s=%s\\n' "\$var" "\$val" >>/, `${file} still writes a raw NAME=value line Compose can misread`);
  }
});
