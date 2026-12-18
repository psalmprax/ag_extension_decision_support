import { Pool } from 'pg';
import { createTables } from '@/services/db/schema';
import { logger } from '@/utils/logger';

/**
 * The backend's start-up schema readiness check, run on its own against one database. The
 * deploy's migration rehearsal (scripts/migration-rehearsal.sh) runs it on a copy of the live
 * database after the new migrations, so a schema the new backend would refuse to start on is
 * found before the live backend is replaced. Read-only.
 */
export async function checkSchemaReadiness(connectionString: string): Promise<void> {
  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 10_000, statement_timeout: 15_000 });
  try {
    await createTables(pool);
  } finally {
    await pool.end();
  }
}

/**
 * The command's exit code: 0 when the backend would start on the database, 1 otherwise. The
 * rehearsal stops the deploy on anything but 0, so every failure path must end here as 1.
 */
export async function runSchemaReadinessCheck(connectionString: string | undefined): Promise<number> {
  if (!connectionString) {
    logger.error('The schema readiness check needs DATABASE_URL');
    return 1;
  }
  try {
    await checkSchemaReadiness(connectionString);
    return 0;
  } catch (error: unknown) {
    logger.error('The schema readiness check failed', { error: error instanceof Error ? error.message : String(error) });
    return 1;
  }
}

if (require.main === module) {
  void runSchemaReadinessCheck(process.env.DATABASE_URL).then((code) => {
    process.exitCode = code;
  });
}
