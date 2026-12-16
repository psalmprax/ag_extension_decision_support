import type { Pool, PoolClient } from 'pg';
import { getPool } from './pool';
import { logger } from '@/utils/logger';

/**
 * Shape returned by `query<T>()`. We use a custom return type (rather than
 * `pg.QueryResult<T>`) so callers don't have to satisfy `pg`'s
 * `QueryResultRow` constraint — the cast is trusted at the runtime boundary.
 */
export interface TypedQueryResult<T> {
  rows: T[];
  rowCount: number;
}

/**
 * Default row type for untyped `query()` calls. Equivalent to
 * `pg.QueryResultRow` (`{ [column: string]: any }`) — preserves the
 * pre-generic behaviour so existing callers that do not pass a row type
 * continue to typecheck without modification. Prefer passing an explicit
 * row interface for new code.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DefaultSqlRow = { [column: string]: any };

/**
 * Execute a raw SQL query against the connection pool with a typed row shape.
 *
 * Pass a row-type parameter to narrow the `rows` array. The default is
 * `DefaultSqlRow` (`{ [column: string]: any }`) which preserves the
 * pre-generic behaviour — new code should pass an explicit row interface
 * from `types/dbRows.ts` for strict typing.
 *
 * **Row-type pattern (canonical for the codebase):**
 * - The row interface mirrors the exact shape returned by the SQL (snake_case
 *   column names as the `pg` driver emits them).
 * - Prefer a row type from `types/dbRows.ts` when one already exists.
 * - For ad-hoc SQL, define a small row interface alongside the call site.
 * - The runtime cast is trusted: TypeScript does not verify that the SQL
 *   columns actually match `T`. Keep row types and SQL in sync.
 *
 * @example
 *   // Typed — preferred for new code
 *   const { rows } = await query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
 *   // Untyped — preserved for backward compatibility with existing callers
 *   const { rows } = await query('SELECT now() AS now');
 *
 * @typeParam T - Row shape returned by the query. Defaults to `DefaultSqlRow`.
 */
export async function query<T = DefaultSqlRow>(
  text: string,
  params?: unknown[],
  options?: { statementTimeoutMs: number; acquireTimeoutMs?: number },
): Promise<TypedQueryResult<T>> {
  const pool = getPool();
  if (!pool) {
    throw new Error('Database not initialized');
  }
  if (options && (!Number.isSafeInteger(options.statementTimeoutMs) || options.statementTimeoutMs <= 0 || options.statementTimeoutMs > 60_000)) {
    throw new Error('Invalid bounded database statement timeout');
  }
  const start = Date.now();
  const res = options === undefined ? await pool.query(text, params) : await withTransaction(async client => {
    const timeout = options.statementTimeoutMs;
    // Server-side cancellation (including lock waits), scoped to this transaction.
    // The setting cannot leak into subsequent users of the pooled connection.
    await client.query("SELECT set_config('statement_timeout', $1, true)", [String(timeout)]);
    return client.query(text, params);
  }, undefined, options.acquireTimeoutMs);
  const duration = Date.now() - start;
  logger.debug('Executed query', { text: text.substring(0, 50), duration, rows: res.rowCount });
  return res as unknown as TypedQueryResult<T>;
}

// Limit outstanding bounded checkouts, including requests whose caller has
// timed out but whose pg connection request has not yet settled.
const pendingBoundedCheckouts = new WeakMap<Pool, number>();
const MAX_PENDING_BOUNDED_CHECKOUTS = 8;

async function acquireClient(pool: Pool, timeoutMs?: number): Promise<PoolClient> {
  if (timeoutMs === undefined) return pool.connect();
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000) {
    throw new Error('Invalid bounded database acquisition timeout');
  }
  const pending = pendingBoundedCheckouts.get(pool) ?? 0;
  if (pending >= MAX_PENDING_BOUNDED_CHECKOUTS || pool.waitingCount > 0 ||
      (pool.idleCount === 0 && pool.totalCount >= (pool.options.max ?? 10))) {
    throw new Error('Database pool busy; optional checkout skipped');
  }
  pendingBoundedCheckouts.set(pool, pending + 1);
  return new Promise<PoolClient>((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      reject(new Error('Database acquisition deadline exceeded'));
    }, timeoutMs);
    // pg does not expose a cancellation API for an outstanding checkout.
    // Release any late client without starting a transaction and consume errors.
    void Promise.resolve().then(() => pool.connect()).then(client => {
      if (expired) client.release();
      else resolve(client);
    }, error => { if (!expired) reject(error); }).finally(() => {
      clearTimeout(timer);
      pendingBoundedCheckouts.set(pool, (pendingBoundedCheckouts.get(pool) ?? 1) - 1);
    });
  });
}

export async function withTransaction<T>(
  callback: (client: PoolClient) => Promise<T>,
  onCommitAttempt?: () => void,
  acquireTimeoutMs?: number,
): Promise<T> {
  const pool = getPool();
  if (!pool) {
    throw new Error('Database not initialized');
  }

  const client = await acquireClient(pool, acquireTimeoutMs);
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    onCommitAttempt?.();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      discard = true;
      logger.warn('Discarding database connection after failed rollback:', rollbackError);
    }
    throw error;
  } finally {
    if (discard) client.release(true);
    else client.release();
  }
}
