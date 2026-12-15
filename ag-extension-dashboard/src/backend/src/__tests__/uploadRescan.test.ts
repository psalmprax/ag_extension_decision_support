/**
 * Uploads not scanned yet are scanned when a scanner answers: a clean one is recorded clean, an
 * infected one is removed from storage and quarantined, a file the scanner cannot check is tried a
 * few times and never holds up the rest, and while the scanner is down nothing is touched.
 */
import net from 'net';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/services/uploadService', () => ({ readStoredUpload: jest.fn(), markUploadMissing: jest.fn(), purgeStoredUpload: jest.fn() }));

import { query } from '@/services/databaseService';
import { ObjectNotFoundError } from '@/services/objectStorageService';
import { markUploadMissing, purgeStoredUpload, readStoredUpload } from '@/services/uploadService';
import { MAX_SCAN_ATTEMPTS, requeueFailedUploads, rescanPendingUploads, uploadScanSummary } from '@/services/uploadRescan';

/** A stand-in clamd: answers PING, and each file by its content (EICAR infected, HUGE over its limit). */
async function fakeClamd(): Promise<{ port: number; close: () => Promise<void> }> {
    const server = net.createServer(socket => {
        let seen = '';
        socket.on('data', chunk => {
            seen += chunk.toString('latin1');
            if (seen.startsWith('zPING')) return void socket.end('PONG\0');
            if (!seen.endsWith('\0\0\0\0')) return;
            if (seen.includes('HUGE')) socket.end('INSTREAM size limit exceeded. ERROR\0');
            else socket.end(seen.includes('EICAR') ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
        });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return { port: (server.address() as net.AddressInfo).port, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

const ENV = ['CLAMD_HOST', 'CLAMD_PORT', 'CLAMD_TIMEOUT_MS'] as const;
const saved = Object.fromEntries(ENV.map(key => [key, process.env[key]]));
afterEach(() => {
    for (const key of ENV) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
    }
});
const useScanner = (port: number) => Object.assign(process.env, { CLAMD_HOST: '127.0.0.1', CLAMD_PORT: String(port), CLAMD_TIMEOUT_MS: '2000' });

const CONTENT: Record<string, string> = { 'huge.mp4': 'HUGE video', 'a.jpg': 'jpeg bytes', 'b.pdf': '%PDF-1.4 EICAR test' };
const WAITING = [
    // The file the scanner cannot check comes first: it must not hold up the others.
    { id: 'too-big', storage_key: 'huge.mp4', scan_attempts: 0 },
    { id: 'clean-photo', storage_key: 'a.jpg', scan_attempts: 0 },
    { id: 'infected-doc', storage_key: 'b.pdf', scan_attempts: 0 },
    { id: 'gone', storage_key: 'c.jpg', scan_attempts: 0 },
];
const updates = () => jest.mocked(query).mock.calls.filter(([sql]) => /^UPDATE/.test(String(sql))).map(([sql, params]) => [String(sql).replace(/\s+/g, ' '), params]);

function waiting(rows: typeof WAITING) {
    jest.mocked(query).mockImplementation((async (sql: string) => (/SELECT id, storage_key, scan_attempts/.test(sql)
        ? { rows, rowCount: rows.length } : { rows: [], rowCount: 1 })) as never);
}

beforeEach(() => {
    jest.clearAllMocks();
    waiting(WAITING);
    jest.mocked(readStoredUpload).mockImplementation(async key => {
        if (!(key in CONTENT)) throw new ObjectNotFoundError(key);
        return Buffer.from(CONTENT[key]!);
    });
});

describe('scanning uploads that were not scanned yet', () => {
    it('records a clean file, removes and quarantines an infected one, and is not held up by a file it cannot scan', async () => {
        const clamd = await fakeClamd();
        useScanner(clamd.port);
        try {
            expect(await rescanPendingUploads()).toEqual({ scanned: 2, infected: 1, failed: 1, scannerUnavailable: false });
        } finally {
            await clamd.close();
        }
        expect(updates()).toEqual([
            ['UPDATE upload_records SET scan_attempts = $2, scan_attempted_at = NOW(), scan_status = $3, scan_detail = $4 WHERE id = $1 AND status = \'active\'', ['too-big', 1, 'pending', 'INSTREAM size limit exceeded. ERROR']],
            ["UPDATE upload_records SET scan_status = 'clean', scan_attempted_at = NOW() WHERE id = $1 AND status = 'active'", ['clean-photo']],
            ["UPDATE upload_records SET status = 'quarantined', scan_status = 'infected', scan_detail = $2, scan_attempted_at = NOW() WHERE id = $1 AND status = 'active'", ['infected-doc', 'Eicar-Test-Signature']],
        ]);
        // Removed from storage too: a public storage address would otherwise still serve it.
        expect(purgeStoredUpload).toHaveBeenCalledWith('b.pdf');
        expect(markUploadMissing).toHaveBeenCalledWith('c.jpg');
    });

    it('gives up on a file the scanner cannot check after a few attempts, and says so', async () => {
        waiting([{ id: 'too-big', storage_key: 'huge.mp4', scan_attempts: MAX_SCAN_ATTEMPTS - 1 }]);
        const clamd = await fakeClamd();
        useScanner(clamd.port);
        try {
            expect(await rescanPendingUploads()).toMatchObject({ failed: 1, scanned: 0 });
        } finally {
            await clamd.close();
        }
        expect(updates()).toEqual([
            ['UPDATE upload_records SET scan_attempts = $2, scan_attempted_at = NOW(), scan_status = $3, scan_detail = $4 WHERE id = $1 AND status = \'active\'', ['too-big', MAX_SCAN_ATTEMPTS, 'scan_failed', 'INSTREAM size limit exceeded. ERROR']],
        ]);
    });

    it('records an infected upload before removing its file, so a failed removal still leaves it quarantined', async () => {
        waiting([{ id: 'infected-doc', storage_key: 'b.pdf', scan_attempts: 0 }]);
        jest.mocked(purgeStoredUpload).mockRejectedValueOnce(new Error('storage unavailable'));
        const clamd = await fakeClamd();
        useScanner(clamd.port);
        try {
            expect(await rescanPendingUploads()).toMatchObject({ infected: 1 });
        } finally {
            await clamd.close();
        }
        const marked = jest.mocked(query).mock.invocationCallOrder.at(-2)!;
        expect(updates()).toEqual([
            ["UPDATE upload_records SET status = 'quarantined', scan_status = 'infected', scan_detail = $2, scan_attempted_at = NOW() WHERE id = $1 AND status = 'active'", ['infected-doc', 'Eicar-Test-Signature']],
            // The file is still in storage: System health says to remove it by hand.
            ["UPDATE upload_records SET scan_status = 'infected_unremoved' WHERE id = $1 AND status = 'quarantined'", ['infected-doc']],
        ]);
        expect(marked).toBeLessThan(jest.mocked(purgeStoredUpload).mock.invocationCallOrder[0]!);
    });

    it('runs one scan at a time: a second request gets the run in progress', async () => {
        const clamd = await fakeClamd();
        useScanner(clamd.port);
        try {
            const [first, second] = await Promise.all([rescanPendingUploads(), rescanPendingUploads()]);
            expect(second).toBe(first);
        } finally {
            await clamd.close();
        }
        expect(updates().filter(([, params]) => (params as unknown[])[0] === 'clean-photo')).toHaveLength(1);
    });

    it('stops a bounded run when its time is up', async () => {
        const clamd = await fakeClamd();
        useScanner(clamd.port);
        try {
            expect(await rescanPendingUploads({ budgetMs: -1 })).toMatchObject({ scanned: 0, failed: 0 });
        } finally {
            await clamd.close();
        }
        expect(updates()).toEqual([]);
    });

    it('tries the least recently tried first', async () => {
        const clamd = await fakeClamd();
        useScanner(clamd.port);
        try {
            await rescanPendingUploads();
        } finally {
            await clamd.close();
        }
        const select = jest.mocked(query).mock.calls.find(([sql]) => /SELECT id, storage_key/.test(String(sql)))![0];
        expect(String(select)).toMatch(/ORDER BY scan_attempted_at ASC NULLS FIRST, created_at ASC/);
    });

    it('touches nothing while the scanner does not answer', async () => {
        const clamd = await fakeClamd();
        await clamd.close();
        useScanner(clamd.port);
        expect(await rescanPendingUploads()).toEqual({ scanned: 0, infected: 0, failed: 0, scannerUnavailable: true });
        expect(query).not.toHaveBeenCalled();
    });

    it('does nothing where no scanner is set up', async () => {
        delete process.env.CLAMD_HOST;
        expect(await rescanPendingUploads()).toEqual({ scanned: 0, infected: 0, failed: 0, scannerUnavailable: false });
        expect(query).not.toHaveBeenCalled();
    });
});

describe('failed historical upload recovery', () => {
    it('requeues at most 20 active failed records without approving or replacing their media', async () => {
        jest.mocked(query).mockResolvedValueOnce({ rows: [], rowCount: 2 });
        await expect(requeueFailedUploads()).resolves.toBe(2);
        const sql = String(jest.mocked(query).mock.calls[0][0]);
        expect(sql).toContain("status = 'active' AND scan_status = 'scan_failed'");
        expect(sql).toContain('LIMIT 20 FOR UPDATE SKIP LOCKED');
        expect(sql).toContain("scan_status = 'pending', scan_attempts = 0");
        expect(sql).not.toContain("scan_status = 'clean'");
        expect(readStoredUpload).not.toHaveBeenCalled();
        expect(purgeStoredUpload).not.toHaveBeenCalled();
    });
});

describe('what System health shows', () => {
    it('counts uploads waiting for a scan, the oldest, those quarantined and those that could not be scanned', async () => {
        process.env.CLAMD_HOST = 'clamav';
        jest.mocked(query)
            .mockResolvedValueOnce({ rows: [{ awaiting: '3', oldest: new Date('2026-12-01T08:00:00Z'), quarantined: '1', failed: '2' }], rowCount: 1 } as never)
            .mockResolvedValueOnce({ rows: [
                { id: 'u1', original_name: 'notes.txt', owner: 'Peter Otieno', created_at: new Date('2026-12-02T09:00:00Z'), scan_status: 'infected', scan_detail: 'Eicar-Test-Signature' },
                { id: 'u2', original_name: 'field.mp4', owner: null, created_at: new Date('2026-12-03T09:00:00Z'), scan_status: 'scan_failed', scan_detail: 'INSTREAM size limit exceeded. ERROR' },
            ], rowCount: 2 } as never);
        expect(await uploadScanSummary()).toEqual({
            scannerConfigured: true, awaitingScan: 3, oldestAwaitingAt: '2026-12-01T08:00:00.000Z', quarantined: 1, scanFailed: 2,
            attention: [
                { id: 'u1', name: 'notes.txt', owner: 'Peter Otieno', uploadedAt: '2026-12-02T09:00:00.000Z', scanStatus: 'infected', detail: 'Eicar-Test-Signature' },
                { id: 'u2', name: 'field.mp4', owner: 'Unknown account', uploadedAt: '2026-12-03T09:00:00.000Z', scanStatus: 'scan_failed', detail: 'INSTREAM size limit exceeded. ERROR' },
            ],
        });
    });
});
