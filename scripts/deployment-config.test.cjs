const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const dashboard = path.resolve(__dirname, '../ag-extension-dashboard');

// Debian packages with a fix the node image does not carry yet: PCRE2, Perl, PAM, zstd, zlib,
// util-linux (CVE-2026-53613), glibc (CVE-2026-136270) and shadow's login and passwd
// (CVE-2026-150246).
const FIXED_BASE_PACKAGES = [
  'libpcre2-8-0', 'perl-base', 'libpam-modules', 'libpam-modules-bin', 'libpam-runtime', 'libpam0g', 'libzstd1', 'zlib1g',
  'bsdutils', 'libblkid1', 'libmount1', 'libsmartcols1', 'libuuid1', 'mount', 'util-linux', 'libc-bin', 'libc6',
  'login', 'passwd',
];

test("backend images take Debian's fixed base packages in the shared base layer", () => {
  const dockerfile = readFileSync(path.join(dashboard, 'src/backend/Dockerfile'), 'utf8');
  const sharedBase = dockerfile.split(/^FROM node-base AS /m)[0].replace(/\\\n\s*/g, ' ');
  const install = sharedBase.match(/^RUN apt-get update && apt-get install -y --no-install-recommends (.+?) && rm -rf \/var\/lib\/apt\/lists\/\*$/m);
  assert.ok(install, 'the shared base layer installs Debian fixes in one RUN');
  const packages = install[1].trim().split(/\s+/);
  for (const name of FIXED_BASE_PACKAGES) assert.ok(packages.includes(name), `${name} is upgraded in the shared base layer`);
  for (const stage of ['deps', 'build', 'development', 'production']) {
    assert.match(dockerfile, new RegExp(`^FROM node-base AS ${stage}$`, 'm'));
  }
});

// The production override refuses to render without explicit datastore passwords.
const PROD_REQUIRED_ENV = {
  DATABASE_PASSWORD: 'compose-config-test-only-db',
  REDIS_PASSWORD: 'compose-config-test-only-redis',
};

function composeConfig(overrides, environment = {}, { withProdSecrets = true } = {}) {
  const files = ['docker-compose.yml', ...overrides];
  const prodEnv = withProdSecrets && overrides.includes('docker-compose.prod.yml') ? PROD_REQUIRED_ENV : {};
  const output = execFileSync('docker', [
    'compose', '--env-file', '/dev/null', '--project-name', 'ag-config-test',
    ...files.flatMap(file => ['-f', file]),
    'config', '--no-env-resolution', '--format', 'json',
  ], {
    cwd: dashboard,
    encoding: 'utf8',
    // Do not read deployment secrets or let a developer's .env mask bad defaults.
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ACME_EMAIL: 'compose-test@example.invalid',
      JWT_SECRET: 'compose-config-test-only-not-for-deployment',
      ...prodEnv,
      ...environment,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(output);
}

function assertDistinctPorts(services) {
  const bindings = [];
  for (const [service, config] of Object.entries(services)) {
    for (const port of config.ports || []) {
      if (!port.published) continue;
      const host = port.host_ip || '0.0.0.0';
      const conflict = bindings.find(binding =>
        binding.published === port.published && binding.protocol === port.protocol &&
        (binding.host === host || ['0.0.0.0', '::'].includes(binding.host) ||
          ['0.0.0.0', '::'].includes(host)));
      assert.equal(conflict, undefined, `${service} conflicts on port ${port.published}`);
      bindings.push({ service, host, published: port.published, protocol: port.protocol });
    }
  }
}

for (const [mode, overrides, frontendTarget] of [
  ['base', [], 5173],
  ['development', ['docker-compose.dev.yml'], 5173],
  ['staging', ['docker-compose.staging.yml'], 80],
  ['production', ['docker-compose.prod.yml'], 80],
]) {
  for (const withAgents of [false, true]) {
    test(`${mode}${withAgents ? ' with agents' : ''}: distinct ports and correct frontend listener`, () => {
      const files = withAgents ? [...overrides, 'docker-compose.agents.yml'] : overrides;
      const { services } = composeConfig(files);
      assertDistinctPorts(services);
      const frontend = services.frontend.ports.filter(port => port.published === '7503');
      assert.equal(frontend.length, 1);
      assert.equal(frontend[0].target, frontendTarget);
      assert.equal(frontend[0].host_ip, '127.0.0.1');
      assert.deepEqual(services['redis-queue'].ports.map(port => [port.host_ip, port.published, port.target]),
        [['127.0.0.1', '7507', 6379]]);
      assert.match(services.backend.environment.QUEUE_REDIS_URL, /@redis-queue:6379$/);
    });
  }
}

for (const missing of Object.keys(PROD_REQUIRED_ENV)) {
  test(`production: refuses to render without ${missing} (no development default)`, () => {
    const environment = { ...PROD_REQUIRED_ENV };
    delete environment[missing];
    assert.throws(
      () => composeConfig(['docker-compose.prod.yml'], environment, { withProdSecrets: false }),
      error => String(error.stderr).includes(`${missing} must be set`));
  });
}

test('production: datastore passwords come from the environment, never the dev defaults', () => {
  const { services } = composeConfig(['docker-compose.prod.yml']);
  assert.equal(services['app-db'].environment.POSTGRES_PASSWORD, PROD_REQUIRED_ENV.DATABASE_PASSWORD);
  assert.equal(services.redis.environment.REDIS_PASSWORD, PROD_REQUIRED_ENV.REDIS_PASSWORD);
  const rendered = JSON.stringify(services);
  assert.ok(!rendered.includes('agext_redis_2024'), 'default redis password leaked into prod config');
  assert.ok(!rendered.includes(':postgres@'), 'default postgres password leaked into prod config');
});

for (const mode of ['staging', 'prod']) {
  test(`${mode}: frontend and queue host ports remain configurable`, () => {
    const { services } = composeConfig([`docker-compose.${mode}.yml`], {
      FRONTEND_PORT: '17503', REDIS_QUEUE_PORT: '17507',
    });
    assertDistinctPorts(services);
    assert.equal(services.frontend.ports.length, 1);
    assert.equal(services.frontend.ports[0].published, '17503');
    assert.equal(services.frontend.ports[0].target, 80);
    assert.equal(services['redis-queue'].ports[0].published, '17507');
  });
}

// The agent services run untrusted model output and scraped pages through tools, so their
// containers get least privilege in every deployment mode.
for (const [mode, overrides] of [
  ['base', []],
  ['staging', ['docker-compose.staging.yml']],
  ['production', ['docker-compose.prod.yml']],
]) {
  test(`${mode}: agent containers cannot gain privileges and have bounded memory and processes`, () => {
    const { services } = composeConfig([...overrides, 'docker-compose.agents.yml']);
    for (const name of ['agent-zero', 'crew-ai']) {
      const service = services[name];
      assert.ok((service.security_opt || []).includes('no-new-privileges:true'), `${name}: no-new-privileges`);
      assert.deepEqual(service.cap_drop, ['ALL'], `${name}: drops every capability`);
      assert.deepEqual(service.cap_add, undefined, `${name}: adds none back`);
      assert.ok(Number(service.mem_limit) > 0, `${name}: memory limit`);
      assert.ok(Number(service.pids_limit) > 0, `${name}: process limit`);
      // deploy.resources.limits.pids needs a recent Compose; the service-level keys work everywhere.
      assert.equal(service.deploy, undefined, `${name}: limits use the service-level keys`);
      assert.equal(service.cpus, undefined, `${name}: no CPU limit (Docker refuses one above the host's CPUs)`);
    }
  });
}
