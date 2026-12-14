const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classifyMigrationDiff } = require('./prisma-migration-replay-check.cjs');

const reverse = {
  stdout: `-- AddForeignKey
ALTER TABLE "public"."sms_feedback" ADD CONSTRAINT "sms_feedback_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
`,
  stderr: 'npm warn config ignoring workspace config\nLoaded Prisma config from prisma.config.ts.\n',
};
const forward = {
  stdout: `-- DropForeignKey
ALTER TABLE "sms_feedback" DROP CONSTRAINT "sms_feedback_tenant_id_fkey";

-- AddForeignKey
ALTER TABLE "sms_feedback" ADD CONSTRAINT "sms_feedback_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
`,
  stderr: reverse.stderr,
};

test('a trailing CLI diagnostic does not corrupt the last FK statement', () => {
  const result = classifyMigrationDiff(forward, reverse);
  assert.deepEqual(result.map(s => s.verdict), ['cosmetic', 'cosmetic']);
  assert.ok(result.every(s => !s.sql.includes('npm warn')));
});

test('missing FK remains structural even when diagnostics mention SQL', () => {
  const result = classifyMigrationDiff(forward, {stdout:'',stderr:reverse.stdout});
  assert.deepEqual(result.map(s => s.verdict), ['structural','structural']);
});

test('changed delete semantics remain structural', () => {
  const changed = {...forward,stdout:forward.stdout.replace('ON DELETE SET NULL', 'ON DELETE CASCADE')};
  assert.ok(classifyMigrationDiff(changed, reverse).some(s => s.verdict === 'structural'));
});

test('genuinely dropped FK remains structural', () => {
  const dropped = {...forward,stdout:forward.stdout.split('-- AddForeignKey')[0]};
  assert.deepEqual(classifyMigrationDiff(dropped, reverse).map(s => s.verdict), ['structural']);
});

test('non-FK missing columns remain structural', () => {
  const missing = {stdout:'-- AlterTable\nALTER TABLE "sms_feedback" ADD COLUMN "new_value" TEXT;\n',stderr:reverse.stderr};
  assert.deepEqual(classifyMigrationDiff(missing, reverse).map(s => s.verdict), ['structural']);
});
