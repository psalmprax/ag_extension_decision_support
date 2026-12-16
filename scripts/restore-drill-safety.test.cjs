'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');

const SCRIPT = path.join(__dirname, '../ag-extension-dashboard/scripts/restore-drill.sh');
const DUMP = '-- PostgreSQL database dump\nCREATE TABLE users(id int);\n-- PostgreSQL database dump complete\n';

function run({ dump = DUMP, badGzip = false, failSql = false, users = 3 } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-drill-test-'));
    try {
        const bin = path.join(dir, 'bin');
        const scripts = path.join(dir, 'scripts');
        fs.mkdirSync(bin);
        fs.mkdirSync(scripts);
        fs.copyFileSync(SCRIPT, path.join(scripts, 'restore-drill.sh'));
        const archive = path.join(dir, 'selected.sql.gz');
        fs.writeFileSync(archive, badGzip ? Buffer.from('not gzip') : gzipSync(dump));
        const log = path.join(dir, 'docker.jsonl');
        const docker = `#!/usr/bin/env node
const fs = require('node:fs');
const a = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(a)+'\\n');
if (a[0] === 'inspect' && a[a.length-1] === 'ag-dashboard-db') { console.log('sha256:fixture-image'); }
else if (a[0] === 'run') { if (!a.includes('sha256:fixture-image')) process.exit(91); }
else if (a[0] === 'exec' && a.includes('--single-transaction')) {
    if (!a.includes('ON_ERROR_STOP=1')) process.exit(92);
    fs.readFileSync(0);
    if (process.env.FAIL_SQL === '1') process.exit(3);
}
else if (a[0] === 'exec' && a.includes('-Atc')) console.log(process.env.USERS+' users, 2 farmers, 1 visits');
else if (a[0] === 'exec' && (a.includes('pg_isready') || a.includes('CREATE DATABASE drill TEMPLATE template0;'))) {}
else if (a[0] === 'rm' && a[1] === '-fv') {}
else process.exit(93);
`;
        fs.writeFileSync(path.join(bin, 'docker'), docker, { mode: 0o755 });
        const result = spawnSync('sh', [path.join(scripts, 'restore-drill.sh'), archive], {
            env: { ...process.env, PATH: bin + ':' + process.env.PATH, TEST_LOG: log, FAIL_SQL: failSql ? '1' : '0', USERS: String(users), BACKUP_S3_BUCKET: '' },
            encoding: 'utf8', timeout: 10000,
        });
        return { status: result.status, out: result.stdout + result.stderr, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [] };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('drill pins the deployed image, isolates the container, restores strictly and cleans its volume', () => {
    const result = run();
    assert.equal(result.status, 0, result.out);
    assert.match(result.out, /dump SHA-256: [a-f0-9]{64}/);
    assert.match(result.out, /\[drill\] ok/);
    const launch = result.calls.find(a => a[0] === 'run');
    assert.ok(launch.includes('--network') && launch.includes('none') && launch.includes('sha256:fixture-image'));
    assert.ok(!launch.includes('-v') && !launch.includes('-p'));
    assert.ok(result.calls.some(a => a.includes('CREATE DATABASE drill TEMPLATE template0;')));
    assert.ok(result.calls.some(a => a.includes('--single-transaction') && a.includes('ON_ERROR_STOP=1')));
    assert.equal(result.calls.at(-1)[0], 'rm');
    assert.equal(result.calls.at(-1)[1], '-fv');
});

test('SQL failure cannot be hidden by positive counts', () => {
    const result = run({ failSql: true });
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, /SQL restore did not complete/);
    assert.doesNotMatch(result.out, /\[drill\] ok/);
    assert.ok(!result.calls.some(a => a.includes('-Atc')));
    assert.equal(result.calls.at(-1)[0], 'rm');
});

test('unfinished and corrupt dumps are rejected before creating a container', () => {
    for (const result of [run({ dump: 'partial' }), run({ badGzip: true })]) {
        assert.notEqual(result.status, 0, result.out);
        assert.equal(result.calls.length, 0);
    }
});

test('empty restored user table is not accepted', () => {
    const result = run({ users: 0 });
    assert.equal(result.status, 1, result.out);
    assert.doesNotMatch(result.out, /\[drill\] ok/);
    assert.equal(result.calls.at(-1)[0], 'rm');
});
