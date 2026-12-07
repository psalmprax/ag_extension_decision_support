/**
 * Uploads accepted while the virus scanner was down are scanned when it answers again: a clean
 * one is recorded clean, an infected one is quarantined (no longer served), and while the scanner
 * stays down nothing is marked. System health reads the counts.
 */
import net from 'net';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/services/uploadService', () => ({ readStoredUpload: jest.fn(), markUploadMissing: jest.fn() }));

import { query } from '@/services/databaseService';
import { ObjectNotFoundError } from '@/services/objectStorageService';
import { markUploadMissing, readStoredUpload } from '@/services/uploadService';
import { rescanPendingUploads, uploadScanSummary } from '@/services/uploadRescan';

/** A stand-in clamd answering each file by its content. */
async function fakeClamd(): Promise<{ port: number; close: () => Promise<void> }> {
    const server = net.createServer(socket => {
        let seen = '';
        socket.on('data', chunk => {
            seen += chunk.toString('latin1');
            if (seen.endsWith('\0\0\0\0')) socket.end(seen.includes('EICAR') ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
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

const PENDING = [
    { id: 'clean-photo', storage_key: 'a.jpg' },
    { id: 'infected-doc', storage_key: 'b.pdf' },
    { id: 'gone', storage_key: 'c.jpg' },
];
const updates = () => jest.mocked(query).mock.calls.filter(([sql]) => /^UPDATE/.test(String(sql))).map(([sql, params]) => [String(sql).replace(/\s+/g, ' '), params]);

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(query).mockImplementation((async (sql: string) => (/SELECT id, storage_key/.test(sql)
        ? { rows: PENDING, rowCount: 3 } : { rows: [], rowCount: 1 })) as never);
    jest.mocked(readStoredUpload).mockImplementation(async key => {
        if (key === 'c.jpg') throw new ObjectNotFoundError('c.jpg');
        return Buffer.from(key === 'b.pdf' ? '%PDF-1.4 EICAR test' : 'jpeg bytes');
    });
});

describe('scanning uploads accepted while the scanner was down', () => {
    it('records a clean file clean, quarantines an infected one, and marks a lost file missing', async () => {
        const clamd = await fakeClamd();
        useScanner(clamd.port);
        try {
            expect(await rescanPendingUploads()).toEqual({ scanned: 2, infected: 1, scannerUnavailable: false });
        } finally {
            await clamd.close();
        }
        expect(updates()).toEqual([
            ['UPDATE upload_records SET scan_status = $2 WHERE id = $1', ['clean-photo', 'clean']],
            ["UPDATE upload_records SET status = 'quarantined', scan_status = 'infected' WHERE id = $1", ['infected-doc']],
        ]);
        expect(markUploadMissing).toHaveBeenCalledWith('c.jpg');
    });

    it('marks nothing while the scanner is still down, and says so', async () => {
        const clamd = await fakeClamd();
        await clamd.close();
        useScanner(clamd.port);
        expect(await rescanPendingUploads()).toEqual({ scanned: 0, infected: 0, scannerUnavailable: true });
        expect(updates()).toEqual([]);
    });

    it('does nothing where no scanner is set up', async () => {
        delete process.env.CLAMD_HOST;
        expect(await rescanPendingUploads()).toEqual({ scanned: 0, infected: 0, scannerUnavailable: false });
        expect(query).not.toHaveBeenCalled();
    });
});

describe('what System health shows', () => {
    it('counts uploads waiting for a scan, the oldest, and those quarantined', async () => {
        process.env.CLAMD_HOST = 'clamav';
        jest.mocked(query).mockResolvedValueOnce({ rows: [{ awaiting: '3', oldest: new Date('2026-12-01T08:00:00Z'), quarantined: '1' }], rowCount: 1 } as never);
        expect(await uploadScanSummary()).toEqual({
            scannerConfigured: true, awaitingScan: 3, oldestAwaitingAt: '2026-12-01T08:00:00.000Z', quarantined: 1,
        });
    });
});
