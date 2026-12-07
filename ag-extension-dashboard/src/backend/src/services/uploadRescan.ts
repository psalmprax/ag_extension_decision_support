/**
 * Uploads accepted while the virus scanner was unreachable (CLAMD_FAIL_OPEN=true) are recorded
 * with scan_status 'pending'. They are scanned here once the scanner answers again; one found
 * infected is quarantined, so it is no longer listed or served. System health shows how many wait.
 */
import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { isScanConfigured, scanBuffer } from '@/services/malwareScanService';
import { ObjectNotFoundError } from '@/services/objectStorageService';
import { markUploadMissing, readStoredUpload } from '@/services/uploadService';

export interface RescanResult {
    scanned: number;
    infected: number;
    /** The scanner stopped answering part way: what is left waits for the next run. */
    scannerUnavailable: boolean;
}

type Outcome = 'clean' | 'infected' | 'unreadable' | 'scanner_unavailable';

/** Scans one waiting upload and records the result. */
async function rescanOne(upload: { id: string; storage_key: string }): Promise<Outcome> {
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
        logger.warn(`[malware-scan] scanner still unavailable (${scan.detail}); waiting uploads stay pending`);
        return 'scanner_unavailable';
    }
    if (scan.status === 'infected') {
        await query(`UPDATE upload_records SET status = 'quarantined', scan_status = 'infected' WHERE id = $1`, [upload.id]);
        logger.error(`[malware-scan] upload ${upload.id} accepted while the scanner was down is infected (${scan.signature}); quarantined`);
        return 'infected';
    }
    await query(`UPDATE upload_records SET scan_status = $2 WHERE id = $1`, [upload.id, scan.status === 'clean' ? 'clean' : 'skipped']);
    return 'clean';
}

export async function rescanPendingUploads(limit = 50): Promise<RescanResult> {
    const result: RescanResult = { scanned: 0, infected: 0, scannerUnavailable: false };
    if (!isScanConfigured()) return result;
    const { rows } = await query<{ id: string; storage_key: string }>(
        `SELECT id, storage_key FROM upload_records
          WHERE scan_status = 'pending' AND status = 'active'
          ORDER BY created_at ASC LIMIT $1`,
        [limit]
    );
    for (const upload of rows) {
        const outcome = await rescanOne(upload);
        if (outcome === 'scanner_unavailable') {
            result.scannerUnavailable = true;
            break;
        }
        if (outcome === 'unreadable') continue;
        result.scanned += 1;
        if (outcome === 'infected') result.infected += 1;
    }
    if (result.scanned) logger.info(`[malware-scan] scanned ${result.scanned} uploads accepted while the scanner was down (${result.infected} infected)`);
    return result;
}

export interface UploadScanSummary {
    scannerConfigured: boolean;
    /** Accepted while the scanner was down, not yet scanned. */
    awaitingScan: number;
    oldestAwaitingAt: string | null;
    /** Found infected after they were accepted; no longer served. */
    quarantined: number;
}

export async function uploadScanSummary(): Promise<UploadScanSummary> {
    const { rows } = await query<{ awaiting: string; oldest: Date | string | null; quarantined: string }>(
        `SELECT COUNT(*) FILTER (WHERE scan_status = 'pending' AND status = 'active') AS awaiting,
                MIN(created_at) FILTER (WHERE scan_status = 'pending' AND status = 'active') AS oldest,
                COUNT(*) FILTER (WHERE status = 'quarantined') AS quarantined
           FROM upload_records`
    );
    const row = rows[0];
    return {
        scannerConfigured: isScanConfigured(),
        awaitingScan: Number(row?.awaiting ?? 0),
        oldestAwaitingAt: row?.oldest ? new Date(row.oldest).toISOString() : null,
        quarantined: Number(row?.quarantined ?? 0),
    };
}
