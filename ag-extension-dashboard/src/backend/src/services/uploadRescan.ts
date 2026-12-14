/**
 * Uploads not scanned yet wait here: those accepted while the virus scanner was unreachable
 * (CLAMD_FAIL_OPEN=true), those stored where no scanner was set up, and those stored before scans
 * were recorded. They are scanned once a scanner answers. One found infected is removed from
 * storage and its record quarantined, so it is no longer listed or served (even from a public
 * storage address). A file the scanner cannot check is tried a few times, then marked
 * 'scan_failed', so it never holds up the uploads behind it. System health shows the counts.
 */
import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { isScanConfigured, pingScanner, scanBuffer } from '@/services/malwareScanService';
import { ObjectNotFoundError } from '@/services/objectStorageService';
import { markUploadMissing, purgeStoredUpload, readStoredUpload } from '@/services/uploadService';

/** Attempts before an upload the scanner cannot check is marked 'scan_failed'. */
export const MAX_SCAN_ATTEMPTS = 3;
const WAITING = `scan_status IN ('pending', 'skipped') AND status = 'active'`;

export interface RescanResult {
    scanned: number;
    infected: number;
    /** Files the scanner answered for with an error this run. */
    failed: number;
    /** The scanner did not answer at all: nothing was tried. */
    scannerUnavailable: boolean;
}

type Upload = { id: string; storage_key: string; scan_attempts: number };
type Outcome = 'clean' | 'infected' | 'failed' | 'unreadable';

async function recordFailedAttempt(upload: Upload, detail: string | undefined): Promise<void> {
    const attempts = upload.scan_attempts + 1;
    const gaveUp = attempts >= MAX_SCAN_ATTEMPTS;
    await query(
        `UPDATE upload_records SET scan_attempts = $2, scan_attempted_at = NOW(), scan_status = $3, scan_detail = $4 WHERE id = $1 AND status = 'active'`,
        [upload.id, attempts, gaveUp ? 'scan_failed' : 'pending', (detail ?? 'scanner error').slice(0, 200)]
    );
    logger.warn(`[malware-scan] could not scan upload ${upload.id} (${detail}); attempt ${attempts} of ${MAX_SCAN_ATTEMPTS}${gaveUp ? ', marked scan_failed' : ''}`);
}

/** Scans one waiting upload and records the result. */
async function rescanOne(upload: Upload): Promise<Outcome> {
    let buffer: Buffer;
    try {
        buffer = await readStoredUpload(upload.storage_key);
    } catch (error) {
        if (error instanceof ObjectNotFoundError) await markUploadMissing(upload.storage_key);
        else logger.warn(`[malware-scan] could not read upload ${upload.id} to scan it:`, error);
        return 'unreadable';
    }
    const scan = await scanBuffer(buffer);
    if (scan.status === 'error' || scan.status === 'skipped') {
        await recordFailedAttempt(upload, scan.detail);
        return 'failed';
    }
    if (scan.status === 'infected') {
        // Recorded first: if removing the file then fails, the record still says what it was.
        await query(
            `UPDATE upload_records SET status = 'quarantined', scan_status = 'infected', scan_detail = $2, scan_attempted_at = NOW() WHERE id = $1 AND status = 'active'`,
            [upload.id, (scan.signature ?? 'unknown signature').slice(0, 200)]
        );
        try {
            await purgeStoredUpload(upload.storage_key);
            logger.error(`[malware-scan] upload ${upload.id} was infected (${scan.signature}); its record is quarantined and deletion succeeded`);
        } catch (error) {
            // Not served by the app, but a public storage address would still serve it: say so on System health.
            await query(`UPDATE upload_records SET scan_status = 'infected_unremoved' WHERE id = $1 AND status = 'quarantined'`, [upload.id]);
            logger.error(`[malware-scan] infected upload ${upload.id} is quarantined but its file could not be removed; remove ${upload.storage_key} by hand:`, error);
        }
        return 'infected';
    }
    await query(`UPDATE upload_records SET scan_status = 'clean', scan_attempted_at = NOW() WHERE id = $1 AND status = 'active'`, [upload.id]);
    return 'clean';
}

/**
 * System-admin recovery only. Requeue a bounded batch of historical failures
 * without changing the upload identity or making the bytes readable.
 * Concurrent recovery requests cannot claim the same failed record.
 */
export async function requeueFailedUploads(): Promise<number> {
    const result = await query(
        `WITH candidates AS (
            SELECT id FROM upload_records
             WHERE status = 'active' AND scan_status = 'scan_failed'
             ORDER BY scan_attempted_at ASC NULLS FIRST, created_at ASC, id
             LIMIT 20 FOR UPDATE SKIP LOCKED
         )
         UPDATE upload_records u SET scan_status = 'pending', scan_attempts = 0,
                scan_attempted_at = NOW()
          FROM candidates c WHERE u.id = c.id
            AND u.status = 'active' AND u.scan_status = 'scan_failed'`
    );
    return result.rowCount;
}

let running: Promise<RescanResult> | null = null;

/**
 * Scans the waiting uploads. The scheduled run and an administrator's "scan now" share one run at a
 * time in this process: a second request waits for the run in progress and gets its result.
 * `budgetMs` bounds a run started from a request, so it answers before the request times out.
 */
export function rescanPendingUploads(options: { limit?: number; budgetMs?: number } = {}): Promise<RescanResult> {
    running ??= runRescan(options.limit ?? 50, options.budgetMs ?? Number.POSITIVE_INFINITY).finally(() => { running = null; });
    return running;
}

async function runRescan(limit: number, budgetMs: number): Promise<RescanResult> {
    const deadline = Date.now() + budgetMs;
    const result: RescanResult = { scanned: 0, infected: 0, failed: 0, scannerUnavailable: false };
    if (!isScanConfigured()) return result;
    if (!(await pingScanner())) {
        result.scannerUnavailable = true;
        return result;
    }
    // Least recently tried first: a file that keeps failing goes to the back of the queue.
    const { rows } = await query<Upload>(
        `SELECT id, storage_key, scan_attempts FROM upload_records
          WHERE ${WAITING}
          ORDER BY scan_attempted_at ASC NULLS FIRST, created_at ASC LIMIT $1`,
        [limit]
    );
    for (const upload of rows) {
        if (Date.now() > deadline) break;
        const outcome = await rescanOne(upload);
        if (outcome === 'failed') result.failed += 1;
        if (outcome === 'clean' || outcome === 'infected') result.scanned += 1;
        if (outcome === 'infected') result.infected += 1;
    }
    if (result.scanned || result.failed) {
        logger.info(`[malware-scan] scanned ${result.scanned} waiting uploads (${result.infected} infected, ${result.failed} could not be scanned)`);
    }
    return result;
}

export interface UploadScanSummary {
    scannerConfigured: boolean;
    /** Not scanned yet: accepted while the scanner was down, stored without one, or stored before scans were recorded. */
    awaitingScan: number;
    oldestAwaitingAt: string | null;
    /** Found infected after they were accepted; removed and no longer served. */
    quarantined: number;
    /** The scanner answered with an error for each of several attempts. */
    scanFailed: number;
    /** The most recent uploads an administrator should look at: found infected, or not scannable. */
    attention: Array<{ id: string; name: string; owner: string; uploadedAt: string; scanStatus: 'infected' | 'infected_unremoved' | 'scan_failed'; detail: string | null }>;
}

export async function uploadScanSummary(): Promise<UploadScanSummary> {
    const { rows } = await query<{ awaiting: string; oldest: Date | string | null; quarantined: string; failed: string }>(
        `SELECT COUNT(*) FILTER (WHERE ${WAITING}) AS awaiting,
                MIN(created_at) FILTER (WHERE ${WAITING}) AS oldest,
                COUNT(*) FILTER (WHERE status = 'quarantined') AS quarantined,
                COUNT(*) FILTER (WHERE scan_status = 'scan_failed' AND status = 'active') AS failed
           FROM upload_records`
    );
    const row = rows[0];
    const { rows: attention } = await query<{
        id: string; original_name: string; owner: string | null; created_at: Date | string; scan_status: 'infected' | 'infected_unremoved' | 'scan_failed'; scan_detail: string | null;
    }>(
        `SELECT r.id, r.original_name, r.created_at, r.scan_status, r.scan_detail,
                NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), '') AS owner
           FROM upload_records r LEFT JOIN users u ON u.id = r.owner_user_id
          WHERE (r.status = 'quarantined' AND r.scan_status IN ('infected', 'infected_unremoved'))
             OR (r.status = 'active' AND r.scan_status = 'scan_failed')
          ORDER BY COALESCE(r.scan_attempted_at, r.created_at) DESC LIMIT 20`
    );
    return {
        attention: attention.map(item => ({
            id: item.id, name: item.original_name, owner: item.owner ?? 'Unknown account',
            uploadedAt: new Date(item.created_at).toISOString(), scanStatus: item.scan_status, detail: item.scan_detail,
        })),
        scannerConfigured: isScanConfigured(),
        awaitingScan: Number(row?.awaiting ?? 0),
        oldestAwaitingAt: row?.oldest ? new Date(row.oldest).toISOString() : null,
        quarantined: Number(row?.quarantined ?? 0),
        scanFailed: Number(row?.failed ?? 0),
    };
}
