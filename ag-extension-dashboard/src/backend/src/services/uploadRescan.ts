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
        `UPDATE upload_records SET scan_attempts = $2, scan_attempted_at = NOW(), scan_status = $3 WHERE id = $1`,
        [upload.id, attempts, gaveUp ? 'scan_failed' : 'pending']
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
    if (scan.status === 'error') {
        await recordFailedAttempt(upload, scan.detail);
        return 'failed';
    }
    if (scan.status === 'infected') {
        await purgeStoredUpload(upload.storage_key);
        await query(
            `UPDATE upload_records SET status = 'quarantined', scan_status = 'infected', scan_attempted_at = NOW() WHERE id = $1`,
            [upload.id]
        );
        logger.error(`[malware-scan] upload ${upload.id} was infected (${scan.signature}); its file was removed and the record quarantined`);
        return 'infected';
    }
    await query(`UPDATE upload_records SET scan_status = 'clean', scan_attempted_at = NOW() WHERE id = $1`, [upload.id]);
    return 'clean';
}

export async function rescanPendingUploads(limit = 50): Promise<RescanResult> {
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
    return {
        scannerConfigured: isScanConfigured(),
        awaitingScan: Number(row?.awaiting ?? 0),
        oldestAwaitingAt: row?.oldest ? new Date(row.oldest).toISOString() : null,
        quarantined: Number(row?.quarantined ?? 0),
        scanFailed: Number(row?.failed ?? 0),
    };
}
