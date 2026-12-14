import { Pool } from 'pg';
import type { PoolClient } from 'pg';
import { migrateOnBoot } from './bootMigration';
import { config } from '@/config';
import { logger } from '@/utils/logger';
import { getPrisma } from '../prismaService';
import { createTables } from './schema';

let pool: Pool | null = null;

async function connectWithRetry(pool: Pool): Promise<PoolClient | null> {
  // Test connection with retry
  let client: PoolClient | null = null;
  let retries = 5;
  while (retries > 0) {
    try {
      client = await pool.connect();
      break;
    } catch (err) {
      retries--;
      if (retries === 0) throw err;
      logger.warn(`Database connection attempt failed, retrying in 2 seconds... (${retries} retries left):`, err instanceof Error ? err.message : err);
      await new Promise(res => setTimeout(res, 2000));
    }
  }
  return client;
}

export async function initializeDatabase(): Promise<void> {
  const isProduction = process.env.NODE_ENV === 'production';
  try {
    pool = new Pool({
      connectionString: config.database.url,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    });

    const client = await connectWithRetry(pool);

    if (!client) {
      throw new Error('Database client connection failed');
    }

    try {
      await client.query('SELECT NOW()');
    } catch (error) {
      client.release(true);
      throw error;
    }
    client.release();

    logger.info('Database connection established');

    // Initialize Prisma
    getPrisma();
    logger.info('Prisma ORM initialized');

    // Schema management ownership:
    //  - Production: the docker entrypoint applies `prisma migrate deploy` BEFORE the
    //    app boots. Boot-time sync is OFF by default there; DB_SYNC_ON_BOOT=true opts a
    //    single-node deployment back in (it then runs under the advisory lock below).
    //  - Dev/test: boot-time sync stays on (DB_SYNC_ON_BOOT=false disables) and applies
    //    the same migrations, so a local database matches production's.
    const syncOnBoot = process.env.DB_SYNC_ON_BOOT === 'true' ||
      (!isProduction && process.env.DB_SYNC_ON_BOOT !== 'false');
    if (syncOnBoot) {
      await migrateOnBoot(pool, config.database.url);
    } else {
      logger.info(
        `Skipping boot-time schema sync (${isProduction ? 'production default — set DB_SYNC_ON_BOOT=true to override' : 'DB_SYNC_ON_BOOT=false'})`
      );
    }

    // Verify even when the deployment runner owns migration execution.
    await createTables(pool);
    // Synthetic data must be provisioned by an explicit fixture command,
    // never selected from arbitrary real users or farmers during startup.
  } catch (error) {
    logger.error('Failed to initialize database:', error);
    // Never expose a partially initialized pool to development request handlers.
    const failedPool = pool;
    pool = null;
    if (failedPool) {
      try {
        await failedPool.end();
      } catch (cleanupError) {
        logger.warn('Failed to close unready database pool:', cleanupError);
      }
    }
    if (isProduction) {
      // Fail fast: a container that stays up while unable to serve any
      // request is a zombie — orchestrators never restart it, Traefik keeps
      // routing to it, and every call 500s. Crashing surfaces the failure
      // and lets the restart policy (plus health gates) handle recovery.
      throw error;
    }
    // Development convenience only: keep the server up without a DB.
    logger.warn('Continuing without database connection (development only)');
  }
}

export function getPool(): Pool | null {
  return pool;
}

/**
 * Get connection pool statistics for monitoring
 */
export function getPoolStats(): { connected: boolean; totalCount: number; idleCount: number; waitingCount: number } {
  if (!pool) {
    return { connected: false, totalCount: 0, idleCount: 0, waitingCount: 0 };
  }
  return {
    connected: true,
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount
  };
}

export async function closeDatabase(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    logger.info('Database connection closed');
  }
}
