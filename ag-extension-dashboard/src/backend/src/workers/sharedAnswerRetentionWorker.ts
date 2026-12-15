import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';

const INTERVAL_MS = 60_000;
const BATCH_SIZE = 200;
let timer: ReturnType<typeof setInterval> | undefined;
let active: Promise<void> | undefined;

/** A transaction-scoped PostgreSQL guard avoids simultaneous cross-replica
 * maintenance without relying on Redis. A durable singleton advances the
 * next eligible execution time in the same statement as the deletion, so a
 * failed transaction does not consume the maintenance interval. Sequential
 * replicas and restarts honor the same database clock. Locked rows are retried.
 */
export async function pruneExpiredSharedAnswers(): Promise<number> {
    const result = await query(
        `WITH guard AS MATERIALIZED (
             SELECT pg_try_advisory_xact_lock(hashtextextended('ag:shared-answer-retention:v1',0)) AS acquired
         ), admitted AS (
             UPDATE shared_answer_retention_state AS state
             SET next_run_at = statement_timestamp() + make_interval(secs => $2::int)
             FROM guard
             WHERE state.id = 1 AND guard.acquired AND state.next_run_at <= statement_timestamp()
             RETURNING state.id
         ), expired AS MATERIALIZED (
             SELECT cache.scope_key FROM shared_answer_cache AS cache CROSS JOIN admitted
             WHERE cache.expires_at <= statement_timestamp()
             ORDER BY cache.expires_at, cache.scope_key LIMIT $1 FOR UPDATE OF cache SKIP LOCKED
         )
         DELETE FROM shared_answer_cache AS cache USING expired WHERE cache.scope_key = expired.scope_key`,
        [BATCH_SIZE, INTERVAL_MS / 1000], { statementTimeoutMs: 2000 },
    );
    return result.rowCount ?? 0;
}

function tick(): void {
    if (active) return;
    active = Promise.resolve().then(pruneExpiredSharedAnswers)
        .then(removed => { if (removed > 0) logger.info('Shared answer cache expiry batch removed rows', { removed }); })
        .catch(() => { logger.warn('Shared answer cache expiry batch failed'); })
        .finally(() => { active = undefined; });
}

export function startSharedAnswerRetention(): void {
    if (timer !== undefined) return;
    timer = setInterval(tick, INTERVAL_MS);
    timer.unref?.();
    tick();
}

/** Stop new ticks and allow the in-flight database operation to settle. */
export async function stopSharedAnswerRetention(): Promise<void> {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    await active;
}
