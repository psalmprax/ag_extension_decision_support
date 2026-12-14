import { trustedWriteEvidenceSql } from '@/services/uploadWriteEvidencePrivileges';
import path from 'path';
import { query } from '@/services/databaseService';
import { purgeStoredUpload } from '@/services/uploadService';
import { logger } from '@/utils/logger';

interface DeletionJob {
    upload_id: string;
    storage_key: string;
    staging_key: string | null;
}

/**
 * Reconcile hard-deleted upload identities independently of their owner.
 * The queue contains no filenames or farmer/account identifiers.
 * Success means strict app-managed purge acknowledged, not provider-wide erasure.
 * Never remove an object still referenced by an upload record.
 */
export async function reconcileDeletedUploads(options: { limit?: number; budgetMs?: number } = {}): Promise<{ purged: number; pending: number }> {
    const deadline = Date.now() + (options.budgetMs ?? 60_000);
    const { rows } = await query<DeletionJob>(
        `SELECT upload_id, storage_key, staging_key FROM upload_deletion_jobs
          WHERE not_before <= NOW()
            AND NOT EXISTS (SELECT 1 FROM upload_promotion_intents p WHERE p.upload_id = upload_deletion_jobs.upload_id)
            AND (client_write_key IS NULL OR EXISTS (
                SELECT 1 FROM upload_client_write_barriers b
                 WHERE b.storage_key = upload_deletion_jobs.client_write_key
                   AND ${trustedWriteEvidenceSql()}
                   AND b.verified_at >= upload_deletion_jobs.client_write_not_before
                   AND b.verified_at <= NOW()
            ))
            AND (attempted_at IS NULL OR attempted_at < NOW() - INTERVAL '5 minutes')
          ORDER BY attempted_at ASC NULLS FIRST, created_at ASC, upload_id LIMIT $1`,
        [options.limit ?? 20]
    );
    let purged = 0;
    for (const job of rows) {
        if (Date.now() >= deadline) break;
        // Atomic attempt claim, allowing recovery after a crashed worker.
        const claim = await query<{ attempts: number }>(
            `UPDATE upload_deletion_jobs SET attempted_at = NOW(), attempts = attempts + 1
              WHERE upload_id = $1 AND not_before <= NOW()
                AND NOT EXISTS (SELECT 1 FROM upload_promotion_intents p WHERE p.upload_id = upload_deletion_jobs.upload_id)
                AND (client_write_key IS NULL OR EXISTS (
                SELECT 1 FROM upload_client_write_barriers b
                 WHERE b.storage_key = upload_deletion_jobs.client_write_key
                   AND ${trustedWriteEvidenceSql()}
                   AND b.verified_at >= upload_deletion_jobs.client_write_not_before
                   AND b.verified_at <= NOW()
            ))
                AND (attempted_at IS NULL OR attempted_at < NOW() - INTERVAL '5 minutes')
              RETURNING attempts`,
            [job.upload_id]
        );
        const attempt = claim.rows[0]?.attempts;
        if (!claim.rowCount || !Number.isSafeInteger(attempt) || attempt < 1) continue;
        try {
            const keys = [...new Set([job.storage_key, job.staging_key].filter((key): key is string => key !== null))];
            if (keys.some(key => !key || path.basename(key) !== key || key.includes('\\') || key === '.' || key === '..')) {
                throw new Error('Deletion ledger contains a non-canonical storage key');
            }
            const references = await query<{ present: boolean }>(
                `SELECT EXISTS (SELECT 1 FROM upload_records
                    WHERE storage_key = ANY($1::text[]) OR direct_staging_key = ANY($1::text[])) AS present`,
                [keys]
            );
            if (references.rows[0]?.present !== false) {
                logger.warn('Upload deletion job blocked by existing object reference or uncertain lookup', { uploadId: job.upload_id });
                continue;
            }
            // Server-generated final/staging keys are never intentionally reused.
            // A provider/DB failure leaves this independent intent available for retry.
            for (const key of keys) await purgeStoredUpload(key);
            const completed = await query(
                'DELETE FROM upload_deletion_jobs WHERE upload_id = $1 AND attempts = $2',
                [job.upload_id, attempt]
            );
            purged += completed.rowCount;
        } catch (error) {
            logger.warn('Hard-deleted upload purge incomplete; will retry', { uploadId: job.upload_id, error });
        }
    }
    const result = await query<{ pending: string }>('SELECT COUNT(*) AS pending FROM upload_deletion_jobs');
    const pending = Number(result.rows[0]?.pending);
    if (!Number.isSafeInteger(pending) || pending < 0) throw new Error('Upload deletion ledger count could not be verified');
    return { purged, pending };
}
