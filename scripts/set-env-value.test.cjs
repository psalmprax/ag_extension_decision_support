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
const needsCompose = { skip: !composeAvailable && !process.env.CI && 'docker compose is not installed here' };

/** The value Docker Compose hands a service for T reading this .env text, or null when it cannot load it. */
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

test('writes a plain value exactly as before, replacing only its own line', () => {
  const out = write('T', 'plain-value_123=xyz', 'A=1\nT=old\nT2=keep\nTX=keep\nB=2\n');
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.env, 'A=1\nT2=keep\nTX=keep\nB=2\nT=plain-value_123=xyz\n');
  assert.equal(out.stdout, '');
});

test('replaces a value written in quotes by an earlier deploy', () => {
  assert.equal(write('T', 'plain', "T='old$value'\n").env, 'T=plain\n');
});

// Values Compose has been reading whole: the line must not change, so neither does what the app gets.
const UNCHANGED = [
  ['outer spaces', '  tok  '],
  ['a carriage return', 'abc\r'],
  ['double quotes around it', '"sk-x"'],
  ['single quotes around it', "'sk-x'"],
  ['a hash with no space before it', 'abc#def'],
  ['a backslash at the end', 'abc\\'],
];
for (const [what, value] of UNCHANGED) {
  test(`writes a value with ${what} as before, so the app keeps reading what it reads now`, () => {
    const out = write('T', value);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.env, `T=${value}\n`);
    assert.equal(out.stdout, '');
  });
}

// Values Compose cut short: written so Compose reads them whole (outer spaces trimmed, as before).
const CUT_SHORT = [
  ['a dollar sign', 'abcdefghij$klmnop123', 'abcdefghij$klmnop123'],
  ['a variable reference', 'ab${HOME}cd', 'ab${HOME}cd'],
  ['a space before a hash', 'abcdefghij klmnop #x', 'abcdefghij klmnop #x'],
  ['a dollar sign and outer spaces', '  ab$cd \r', 'ab$cd'],
];
for (const [what, value, read] of CUT_SHORT) {
  test(`quotes a value with ${what}, so Compose reads it whole`, needsCompose, () => {
    assert.notEqual(composeReads(`T=${value}\n`), read, 'Compose should cut this value short when it is written unquoted');
    const out = write('T', value);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(composeReads(out.env), read);
    assert.equal(out.stdout, '', 'quoting needs no message, and a message would describe the secret in a public log');
  });
}

test('quotes a value whose opening quote is never closed, so Compose can load .env again', needsCompose, () => {
  assert.equal(composeReads('T="abcdef\n'), null, 'Compose should not load this line unquoted');
  const out = write('T', '"abcdef');
  assert.equal(out.status, 0, out.stderr);
  assert.equal(composeReads(out.env), '"abcdef');
});

test('keeps the old line, with a warning, when a cut-short value holds a single quote or ends in a backslash', needsCompose, () => {
  for (const value of ["ab$c'd", 'ab$c\\']) {
    const out = write('T', value);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.env, `T=${value}\n`);
    assert.match(out.stdout, /::warning::T cannot be written so that Docker Compose reads it whole/);
  }
});

test('stops, before writing, when an unloadable value cannot be quoted', () => {
  const out = write('T', "'abc", 'T=old\n');
  assert.equal(out.status, 1);
  assert.equal(out.env, 'T=old\n');
  assert.match(out.stderr, /::error::T cannot be written so that Docker Compose can load \.env/);
});

test('leaves keys that sign or encrypt as Compose has been reading them, and says so', () => {
  for (const name of ['JWT_SECRET', 'CREDENTIAL_ENCRYPTION_KEY', 'SHARE_SIGNING_KEY']) {
    const out = write(name, 'abcdefgh$ijklmnop');
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.env, `${name}=abcdefgh$ijklmnop\n`);
    assert.match(out.stdout, new RegExp(`::warning::${name} is left as Docker Compose has been reading it`));
  }
});

test('keeps a trailing line break of the value and warns about it', () => {
  const out = write('T', 'value\n');
  assert.equal(out.env, 'T=value\n\n');
  assert.match(out.stdout, /::warning::T holds a line break/);
});

test('never prints the value it writes', () => {
  for (const [name, value] of [['T', 'secret$value'], ['T', "secret$va'lue"], ['JWT_SECRET', 'secret$value'], ['T', "'secret"]]) {
    const out = write(name, value);
    assert.doesNotMatch(out.stdout + out.stderr, /secret\$|va'lue|'secret/);
  }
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
