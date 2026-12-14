import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Pool } from 'pg';
import { logger } from '@/utils/logger';

const execute = promisify(execFile);
const SCHEMA_SYNC_LOCK_ID = 727401;
const LOCK_TIMEOUT_MS = 30_000;
const MIGRATION_TIMEOUT_MS = 180_000;
const OUTPUT_LIMIT = 1024 * 1024;

/** The CLI is the only writer of persistent schema during boot. */
async function deploy(databaseUrl: string): Promise<void> {
  try {
    await execute('./node_modules/.bin/prisma', ['migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      timeout: MIGRATION_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      maxBuffer: OUTPUT_LIMIT,
    });
  } catch {
    // CLI diagnostics may contain a connection string or customer data.
    // The operator can run the same command directly for detailed diagnostics.
    throw new Error('Boot migration failed or exceeded its time/output limit; run prisma migrate deploy to diagnose');
  }
}

/**
 * Serialize boot migration on a dedicated PostgreSQL session. A server-side
 * timeout bounds lock acquisition; closing the session always releases the
 * advisory lock, including on an uncertain migration outcome.
 */
export async function migrateOnBoot(
  pool: Pool,
  databaseUrl: string,
  runMigration: (url: string) => Promise<void> = deploy,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("SELECT set_config('statement_timeout', $1, false)", [String(LOCK_TIMEOUT_MS)]);
    await client.query('SELECT pg_advisory_lock($1)', [SCHEMA_SYNC_LOCK_ID]);
    logger.info('Running database schema sync with advisory lock held');
    await runMigration(databaseUrl);
    logger.info('Database schema sync completed');
  } finally {
    // Never return a session with a session-level timeout or lock to the pool.
    client.release(true);
  }
}
