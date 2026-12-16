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

test('removing two equivalent foreign keys with only one replacement is structural', () => {
  const extra = reverse.stdout.replaceAll('sms_feedback_tenant_id_fkey', 'duplicate_fk');
  const db = {...reverse, stdout: reverse.stdout + extra};
  const diff = {...forward, stdout: forward.stdout.replace('-- AddForeignKey', '-- DropForeignKey\nALTER TABLE "sms_feedback" DROP CONSTRAINT "duplicate_fk";\n\n-- AddForeignKey')};
  assert.ok(classifyMigrationDiff(diff, db).some(s => s.verdict === 'structural'));
});

test('same constraint name on an unrelated table cannot satisfy a foreign key', () => {
  const db = {...reverse, stdout: reverse.stdout.replace('"public"."sms_feedback"', '"public"."other_table"')};
  assert.deepEqual(classifyMigrationDiff(forward, db).map(s => s.verdict), ['structural','structural']);
});

test('missing unique index is structural', () => {
  const diff = {stdout:'-- CreateIndex\nCREATE UNIQUE INDEX "unique_actor" ON "sms_feedback"("tenant_id");\n',stderr:''};
  assert.equal(classifyMigrationDiff(diff, reverse)[0].verdict, 'structural');
});

test('dropping a unique index is structural', () => {
  const db = {...reverse,stdout:reverse.stdout+'\n-- CreateIndex\nCREATE UNIQUE INDEX "public"."unique_actor" ON "public"."sms_feedback"("tenant_id");\n'};
  const diff = {stdout:'-- DropIndex\nDROP INDEX "unique_actor";\n',stderr:''};
  assert.equal(classifyMigrationDiff(diff, db)[0].verdict, 'structural');
});

test('ordinary index creation remains cosmetic outside strict mode', () => {
  const diff = {stdout:'-- CreateIndex\nCREATE INDEX "actor_lookup" ON "sms_feedback"("tenant_id");\n',stderr:''};
  assert.equal(classifyMigrationDiff(diff, reverse)[0].verdict, 'cosmetic');
});

const { REQUIRED_RAW_TABLES, validateRawTableOwnership } = require('./prisma-raw-table-ownership.cjs');
const ordinarySchema = 'model Example {\n  id String @id\n  @@map("example")\n}\n';
const rawReplay = Object.keys(REQUIRED_RAW_TABLES).map(table => 'CREATE TABLE "public"."' + table + '" (\n  "id" UUID\n);').join('\n');

test('all required raw tables exist and the optional legacy table is not required', () => {
  assert.deepEqual(validateRawTableOwnership(ordinarySchema, rawReplay, {requireReplayTables:true}), []);
});

test('missing raw migration-owned table is rejected', () => {
  const missing = rawReplay.replace('CREATE TABLE "public"."agent_tasks"', 'CREATE TABLE "public"."wrong_name"');
  assert.match(validateRawTableOwnership(ordinarySchema, missing, {requireReplayTables:true}).join('\n'), /Missing migration-owned raw table: agent_tasks/);
});

test('a newly Prisma-managed raw table cannot retain its exception', () => {
  const managed = ordinarySchema + 'model AgentTask {\n  id String @id\n  @@map("agent_tasks")\n}\n';
  assert.match(validateRawTableOwnership(managed, rawReplay).join('\n'), /overlaps Prisma-managed table: agent_tasks/);
});

test('unmapped Prisma models cannot be allowlisted by their own names', () => {
  assert.match(validateRawTableOwnership(ordinarySchema, '', {allowTables:new Set(['Example','example'])}).join('\n'), /overlaps Prisma-managed table: example/);
  const unmapped = 'model Example {\n  id String @id\n}\n';
  assert.match(validateRawTableOwnership(unmapped, '', {allowTables:new Set(['Example'])}).join('\n'), /overlaps Prisma-managed table: Example/);
});

test('raw-table additions are not silently accepted as allowlisted drops', () => {
  const diff = {stdout:'-- AlterTable\nALTER TABLE "agent_tasks" ADD COLUMN "unexpected" TEXT;\n',stderr:''};
  assert.equal(classifyMigrationDiff(diff, reverse)[0].verdict, 'structural');
});
