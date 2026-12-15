import { trustedWriteEvidenceSql } from '@/services/uploadWriteEvidencePrivileges';
import path from 'path';
import { query, withTransaction } from '@/services/databaseService';
import { purgeStoredUpload } from '@/services/uploadService';
import { logger } from '@/utils/logger';

interface PromotionJob { final_key: string; upload_id: string; kind: 'staged' | 'standard' }

// A writing intent may represent an ambiguous or still-running PUT. Do not
// infer its outcome from age. Only externally verified irreversible write
// quiescence permits its cleanup. A written intent records a successful
// single-attempt server PUT; after the recovery grace it can be claimed.
const eligible = () => `(
    state = 'purge_pending'
    OR (state = 'written' AND written_at < NOW() - INTERVAL '5 minutes')
    OR (state = 'writing' AND EXISTS (
        SELECT 1 FROM upload_client_write_barriers b
         WHERE b.storage_key = upload_promotion_intents.final_key
           AND ${trustedWriteEvidenceSql()}
           -- A refused conditional PUT may belong to a pre-existing
           -- external object. Quiescence alone cannot authorize its removal.
           AND b.orphan_purge_authorized IS TRUE
           AND b.verified_at >= upload_promotion_intents.created_at
           AND b.verified_at <= NOW()
    ))
)`;

export async function reconcilePromotionIntents(options: { limit?: number; budgetMs?: number } = {}): Promise<{ purged: number; pending: number }> {
    const deadline = Date.now() + (options.budgetMs ?? 60_000);
    const { rows } = await query<PromotionJob>(
        `SELECT final_key, upload_id, kind FROM upload_promotion_intents
          WHERE ${eligible()}
            AND (attempted_at IS NULL OR attempted_at < NOW() - INTERVAL '5 minutes')
          ORDER BY attempted_at ASC NULLS FIRST, created_at ASC, final_key LIMIT $1`,
        [options.limit ?? 20]);
    let purged = 0;
    for (const job of rows) {
        if (Date.now() >= deadline) break;
        // The activation trigger locks this same intent and requires written.
        // Once claimed, it cannot become a live upload.
        const claim = await query<{ attempts: number }>(
            `UPDATE upload_promotion_intents SET state='purge_pending', attempted_at=NOW(), attempts=attempts+1
              WHERE final_key=$1 AND upload_id=$2 AND ${eligible()}
                AND (attempted_at IS NULL OR attempted_at < NOW() - INTERVAL '5 minutes')
              RETURNING attempts`, [job.final_key, job.upload_id]);
        const attempt = claim.rows[0]?.attempts;
        if (!claim.rowCount || !Number.isSafeInteger(attempt) || attempt < 1) continue;
        try {
            const key = job.final_key;
            if (!key || path.basename(key) !== key || key.includes('\\') || key === '.' || key === '..') {
                throw new Error('Promotion intent contains a non-canonical key');
            }
            // A standard reservation is itself the intended reference. Move it
            // to non-readable deletion_pending after the irreversible claim.
            if (job.kind === 'standard') {
                await query(
                    `UPDATE upload_records SET status='deletion_pending',purge_attempted_at=NOW()
                      WHERE id=$1 AND storage_key=$2 AND direct_staging_key IS NULL
                        AND status IN ('server_pending','deletion_pending')`, [job.upload_id,key]);
            }
            const refs = await query<{ present: boolean }>(
                `SELECT EXISTS (SELECT 1 FROM upload_records
                   WHERE (storage_key=$1 OR direct_staging_key=$1)
                     AND NOT ($3='standard' AND id=$2 AND storage_key=$1 AND direct_staging_key IS NULL
                              AND status='deletion_pending')) AS present`,
                [key,job.upload_id,job.kind]);
            if (refs.rows[0]?.present !== false) {
                logger.warn('Promotion purge blocked by a live or uncertain object reference', { finalKey: key });
                continue;
            }
            await purgeStoredUpload(key);
            const completed = await withTransaction(async client => {
                const settled = await client.query(
                    "DELETE FROM upload_promotion_intents WHERE final_key=$1 AND attempts=$2 AND state='purge_pending'",
                    [key,attempt]);
                if (settled.rowCount === 1 && job.kind === 'standard') {
                    await client.query(
                        `UPDATE upload_records SET status='deleted',deleted_at=COALESCE(deleted_at,NOW()),purge_confirmed_at=NOW()
                          WHERE id=$1 AND storage_key=$2 AND status='deletion_pending'`,
                        [job.upload_id,key]);
                }
                return settled.rowCount ?? 0;
            });
            purged += completed;
        } catch (error) {
            logger.warn('Unused final object purge remains pending; will retry', { finalKey: job.final_key, error });
        }
    }
    const result = await query<{ pending: string }>('SELECT COUNT(*) AS pending FROM upload_promotion_intents');
    const pending = Number(result.rows[0]?.pending);
    if (!Number.isSafeInteger(pending) || pending < 0) throw new Error('Promotion intent count could not be verified');
    return { purged, pending };
}
