import type { Pool } from 'pg';
import { logger } from '@/utils/logger';

// The deployed migrations own all of these tables. Retain the old export
// name for callers, but never repair data or modify the schema during boot.
const REQUIRED_TABLES = [
  'activity_claims',
  'advisory_dispatches',
  'advisory_preferences',
  'advisory_workflows',
  'agent_memories',
  'agent_tasks',
  'agent_telemetry',
  'alerts',
  'autonomous_campaign_runs',
  'chat_conversations',
  'chat_messages',
  'crop_cycle_milestones',
  'crop_cycles',
  'data_consents',
  'data_export_requests',
  'diagnosis_events',
  'district_adjacency',
  'email_approvals',
  'email_templates',
  'farmer_assignment_history',
  'farmer_onboarding_sessions',
  'farmer_tenant_backfill',
  'farmers',
  'login_history',
  'messaging_inbound_events',
  'notifications',
  'offline_mutations',
  'offline_queue_items',
  'pending_paypal_payments',
  'recommendation_outcomes',
  'recommendation_reviews',
  'regional_agronomy_skills',
  'reports',
  'shared_answer_cache',
  'shared_answer_retention_state',
  'soil_lab_results',
  'telegram_messages',
  'tenant_channel_configs',
  'tenant_memberships',
  'tenants',
  'upload_records',
  'user_sessions',
  'users',
  'visit_attachments',
  'visits',
];

interface SchemaReadiness {
  missing_tables: string[];
  routine_exists: boolean;
  vector_installed: boolean;
}

/** Read-only readiness check after migrations; does not provision tables. */
export async function createTables(pool: Pool): Promise<void> {
  const result = await pool.query<SchemaReadiness>(
    `SELECT ARRAY(
             SELECT name FROM unnest($1::text[]) AS required(name)
             WHERE to_regclass('public.' || name) IS NULL ORDER BY name
           ) AS missing_tables,
           to_regprocedure('public.cosine_similarity(double precision[],double precision[])') IS NOT NULL AS routine_exists,
           EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS vector_installed`,
    [REQUIRED_TABLES],
  );

  const readiness = result.rows[0];
  if (!readiness) throw new Error('Database schema readiness check returned no result');
  if (readiness.missing_tables.length > 0) {
    throw new Error('Required migration-owned tables missing: ' + readiness.missing_tables.join(', '));
  }
  if (!readiness.routine_exists) {
    throw new Error('Migration-owned cosine similarity routine missing');
  }
  if (!readiness.vector_installed) {
    logger.warn('pgvector is not installed; provision it before applying retrieval migrations to enable indexed vector search');
  }
  logger.info('Migration-owned database schema readiness verified');
}
