import { spawn } from 'node:child_process';
import type { Pool } from 'pg';
import { logger } from '@/utils/logger';

const SCHEMA_SYNC_LOCK_ID = 727401;
const LOCK_TIMEOUT_MS = 30_000;
const MIGRATION_TIMEOUT_MS = 180_000;
const OUTPUT_LIMIT = 1024 * 1024;

/** Bound a real migration process, including its inherited stdout/stderr.
 * On POSIX, isolate it in a process group so cancellation reaches the engine
 * as well as the CLI. Never log the subprocess's potentially sensitive output.
 */
export function runBoundedMigrationCommand(
  command: string,
  args: string[],
  databaseUrl: string,
  limits = { timeoutMs: MIGRATION_TIMEOUT_MS, outputBytes: OUTPUT_LIMIT },
): Promise<void> {
  if (!Number.isSafeInteger(limits.timeoutMs) || limits.timeoutMs < 1 || limits.timeoutMs > MIGRATION_TIMEOUT_MS
      || !Number.isSafeInteger(limits.outputBytes) || limits.outputBytes < 1 || limits.outputBytes > OUTPUT_LIMIT) {
    return Promise.reject(new Error('Invalid boot migration execution limits'));
  }
  return new Promise((resolve, reject) => {
    const grouped = process.platform !== 'win32';
    const child = spawn(command, args, {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: grouped,
    });
    let bytes = 0;
    let failure: string | undefined;
    function terminate(reason: string): void {
      if (failure) return;
      failure = reason;
      try {
        if (grouped && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // The process may already have exited. Still attempt direct cleanup.
        child.kill('SIGKILL');
      }
    }
    const timer = setTimeout(() => terminate('time limit exceeded'), limits.timeoutMs);
    function consume(chunk: Buffer): void {
      bytes += chunk.length;
      if (bytes > limits.outputBytes) terminate('output limit exceeded');
    }
    child.stdout?.on('data', consume);
    child.stderr?.on('data', consume);
    child.once('error', () => { terminate('could not start or control process'); });
    child.once('close', code => {
      clearTimeout(timer);
      // A CLI can exit while a descendant with independent stdio remains.
      // Do not report a successful migration with an orphaned process group.
      if (grouped && child.pid && !failure) {
        try {
          process.kill(-child.pid, 'SIGKILL');
          failure = 'migration process group remained after CLI exit';
        } catch (error) {
          const errno = error as NodeJS.ErrnoException;
          if (errno.code !== 'ESRCH') failure = 'migration process group cleanup could not be confirmed';
        }
      }
      if (failure || code !== 0) {
        reject(new Error('Boot migration failed: ' + (failure ?? 'nonzero exit') + '; run prisma migrate deploy to diagnose'));
      } else {
        resolve();
      }
    });
  });
}

/** The CLI is the only writer of persistent schema during boot. */
async function deploy(databaseUrl: string): Promise<void> {
  // Native Windows cannot provide the POSIX process-group guarantee with
  // this runner. Keep migrations explicit there rather than silently weaken
  // cleanup; manual migrate deploy + DB_SYNC_ON_BOOT=false is supported.
  if (process.platform === 'win32') {
    throw new Error('Automatic boot migrations require POSIX process groups; run prisma migrate deploy explicitly and set DB_SYNC_ON_BOOT=false');
  }
  await runBoundedMigrationCommand('./node_modules/.bin/prisma', ['migrate', 'deploy'], databaseUrl);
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
  lockTimeoutMs = LOCK_TIMEOUT_MS,
): Promise<void> {
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 1 || lockTimeoutMs > LOCK_TIMEOUT_MS) {
    throw new Error('Invalid boot migration lock timeout');
  }
  const client = await pool.connect();
  try {
    await client.query("SELECT set_config('statement_timeout', $1, false)", [String(lockTimeoutMs)]);
    await client.query('SELECT pg_advisory_lock($1)', [SCHEMA_SYNC_LOCK_ID]);
    logger.info('Running database schema sync with advisory lock held');
    await runMigration(databaseUrl);
    logger.info('Database schema sync completed');
  } finally {
    // Never return a session with a session-level timeout or lock to the pool.
    client.release(true);
  }
}
