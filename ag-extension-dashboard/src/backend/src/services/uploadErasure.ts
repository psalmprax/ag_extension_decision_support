import { trustedWriteEvidenceSql } from '@/services/uploadWriteEvidencePrivileges';
import { query } from '@/services/databaseService';
import { purgeStoredUpload } from '@/services/uploadService';
import { logger } from '@/utils/logger';

interface PendingUpload {
    id: string;
    storage_key: string;
    direct_staging_key: string | null;
}

/**
 * Retry application-managed object deletion, not a proof of provider-wide
 * erasure (versions, replicas, backups and previously issued PUTs need separate
 * controls). deletion_pending is non-readable and continues to count toward quota.
 */
export async function reconcileUploadErasure(options: { farmerId?: string; limit?: number; budgetMs?: number } = {}): Promise<{ purged: number; pending: number }> {
    const farmerId = options.farmerId ?? null;
    const limit = options.limit ?? 20;
    const deadline = Date.now() + (options.budgetMs ?? 60_000);
    const { rows } = await query<PendingUpload>(
        `SELECT id, storage_key, direct_staging_key FROM upload_records
          WHERE status = 'deletion_pending'
            AND ($1::uuid IS NULL OR farmer_id = $1)
            AND NOT EXISTS (SELECT 1 FROM upload_promotion_intents p WHERE p.upload_id = upload_records.id)
            AND (client_write_key IS NULL OR EXISTS (
                SELECT 1 FROM upload_client_write_barriers b
                 WHERE b.storage_key = upload_records.client_write_key
                   AND ${trustedWriteEvidenceSql()}
                   AND b.verified_at >= upload_records.created_at + INTERVAL '1 hour'
                   AND b.verified_at <= NOW()
            ))
          ORDER BY purge_attempted_at ASC NULLS FIRST, created_at ASC, id LIMIT $2`,
        [farmerId, limit]
    );
    let purged = 0;
    for (const row of rows) {
        if (Date.now() >= deadline) break;
        // A fresh attempt timestamp prevents permanently failing objects
        // from monopolising the next batch. Concurrent deletes of the same
        // immutable key are idempotent; only one CAS releases the quota.
        const attempted = await query(
            `UPDATE upload_records SET purge_attempted_at = NOW()
              WHERE id = $1 AND status = 'deletion_pending'`,
            [row.id]
        );
        if (!attempted.rowCount) continue;
        try {
            await purgeStoredUpload(row.storage_key);
            if (row.direct_staging_key && row.direct_staging_key !== row.storage_key) {
                await purgeStoredUpload(row.direct_staging_key);
            }
            const completed = await query(
                `UPDATE upload_records SET status = 'deleted', deleted_at = COALESCE(deleted_at, NOW()),
                    purge_confirmed_at = NOW()
                  WHERE id = $1 AND status = 'deletion_pending'`,
                [row.id]
            );
            purged += completed.rowCount;
        } catch (error) {
            // Leave durable pending state and quota intact; retry in a later batch.
            logger.warn('Upload erasure purge incomplete; will retry', { uploadId: row.id, error });
        }
    }
    const count = await query<{ pending: string }>(
        `SELECT COUNT(*) AS pending FROM upload_records
          WHERE status = 'deletion_pending' AND ($1::uuid IS NULL OR farmer_id = $1)`,
        [farmerId]
    );
    const pending = Number(count.rows[0]?.pending);
    if (!Number.isSafeInteger(pending) || pending < 0) throw new Error('Upload erasure count could not be verified');
    return { purged, pending };
}
