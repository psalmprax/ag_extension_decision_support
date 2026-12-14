/**
 * Raw SQL ownership is an explicit exception to Prisma parity, not permission
 * for a migration to omit a required table. Source paths are relative to the
 * backend's prisma/migrations directory.
 */
const CONSOLIDATED = '20261115120000_consolidate_runtime_ddl';
const REQUIRED_RAW_TABLES = Object.freeze({
  agent_tasks: '20260817000000_data_governance',
  tenant_channel_configs: CONSOLIDATED,
  telegram_messages: CONSOLIDATED,
  farmer_onboarding_sessions: CONSOLIDATED,
  messaging_inbound_events: CONSOLIDATED,
  autonomous_campaign_runs: CONSOLIDATED,
  regional_agronomy_skills: CONSOLIDATED,
  agent_memories: CONSOLIDATED,
  agent_telemetry: CONSOLIDATED,
  email_templates: CONSOLIDATED,
  email_approvals: CONSOLIDATED,
  farmer_tenant_backfill: '20261210100000_farmer_tenant_from_officer',
});
// Legacy reference-only DDL; not read or written by the current application.
// May still exist in a manually provisioned older deployment.
const OPTIONAL_LEGACY_TABLES = new Set(['scheduled_notifications']);
const ALLOW_TABLES = new Set([...Object.keys(REQUIRED_RAW_TABLES), ...OPTIONAL_LEGACY_TABLES]);

function prismaTableNames(schema) {
  const tables = new Set();
  for (const match of schema.matchAll(/^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm)) {
    const mapped = match[2].match(/^\s*@@map\("([^"]+)"\)/m);
    tables.add(mapped ? mapped[1] : match[1]);
  }
  return tables;
}

function replayTableNames(sql) {
  const tables = new Set();
  for (const match of sql.matchAll(/^\s*CREATE TABLE\s+(?:"[^"]+"\.)?"([^"]+)"\s*\(/gm)) {
    tables.add(match[1]);
  }
  return tables;
}

function validateRawTableOwnership(schema, reverseSql, options = {}) {
  const { allowTables = ALLOW_TABLES, requireReplayTables = false } = options;
  const managed = prismaTableNames(schema);
  const errors = [];
  if (managed.size === 0) errors.push('Could not identify Prisma-managed models');
  for (const table of allowTables) {
    if (managed.has(table)) errors.push('Raw SQL exception overlaps Prisma-managed table: ' + table);
  }
  if (requireReplayTables) {
    const replayed = replayTableNames(reverseSql);
    for (const [table, migration] of Object.entries(REQUIRED_RAW_TABLES)) {
      if (!replayed.has(table)) errors.push('Missing migration-owned raw table: ' + table + ' (' + migration + ')');
    }
  }
  return errors;
}

module.exports = { REQUIRED_RAW_TABLES, OPTIONAL_LEGACY_TABLES, ALLOW_TABLES, validateRawTableOwnership };
