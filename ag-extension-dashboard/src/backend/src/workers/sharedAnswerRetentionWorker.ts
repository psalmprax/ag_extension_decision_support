import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';

const INTERVAL_MS = 60_000;
const BATCH_SIZE = 200;
let timer: ReturnType<typeof setInterval> | undefined;
let active: Promise<void> | undefined;

/** A transaction-scoped PostgreSQL guard avoids simultaneous cross-replica
 * maintenance without relying on Redis. Locked rows are left for a later tick.
 * A batch is bounded; expiry backlog may require subsequent ticks.
 */
export async function pruneExpiredSharedAnswers(): Promise<number> {
    const result = await query(
        `WITH guard AS MATERIALIZED (
             SELECT pg_try_advisory_xact_lock(hashtextextended('ag:shared-answer-retention:v1',0)) AS acquired
         ), expired AS MATERIALIZED (
             SELECT cache.scope_key FROM shared_answer_cache AS cache CROSS JOIN guard
             WHERE guard.acquired AND cache.expires_at <= NOW()
             ORDER BY cache.expires_at, cache.scope_key LIMIT $1 FOR UPDATE OF cache SKIP LOCKED
         )
         DELETE FROM shared_answer_cache AS cache USING expired WHERE cache.scope_key = expired.scope_key`,
        [BATCH_SIZE], { statementTimeoutMs: 2000 },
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
