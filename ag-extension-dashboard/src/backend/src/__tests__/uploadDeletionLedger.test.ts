import { query } from '@/services/databaseService';
import { purgeStoredUpload } from '@/services/uploadService';
import { reconcileDeletedUploads } from '@/services/uploadDeletionLedger';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/services/uploadService', () => ({ purgeStoredUpload: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));

const q = jest.mocked(query);
const purge = jest.mocked(purgeStoredUpload);
const job = { upload_id: 'upload-1', storage_key: 'final.png', staging_key: 'direct-staging-source.png' };
const result = (rows: object[] = [], rowCount = rows.length) => ({ rows, rowCount });

beforeEach(() => { jest.resetAllMocks(); purge.mockResolvedValue(undefined); });

it('purges both detached keys and removes the job only after acknowledgement', async () => {
    q.mockResolvedValueOnce(result([job])).mockResolvedValueOnce(result([{ attempts: 1 }]))
        .mockResolvedValueOnce(result([{ present: false }])).mockResolvedValueOnce(result([], 1))
        .mockResolvedValueOnce(result([{ pending: '0' }]));
    await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 1, pending: 0 });
    expect(purge.mock.calls).toEqual([['final.png'], ['direct-staging-source.png']]);
    expect(q.mock.calls[0][0]).toContain('not_before <= NOW()');
    expect(q.mock.calls[0][0]).toContain('upload_client_write_barriers');
    expect(q.mock.calls[1][0]).toContain('upload_client_write_barriers');
    expect(q.mock.calls[1][0]).toContain("INTERVAL '5 minutes'");
    expect(q.mock.invocationCallOrder[3]).toBeGreaterThan(purge.mock.invocationCallOrder[1]);
    expect(q.mock.calls[3][0]).toContain('AND attempts = $2');
    expect(q.mock.calls[3][1]).toEqual(['upload-1', 1]);
});
it('retains failed jobs and never completes a partial purge', async () => {
    q.mockResolvedValueOnce(result([job])).mockResolvedValueOnce(result([{ attempts: 1 }]))
        .mockResolvedValueOnce(result([{ present: false }])).mockResolvedValueOnce(result([{ pending: '1' }]));
    purge.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('storage offline'));
    await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
    expect(q.mock.calls.some(([sql]) => sql.startsWith('DELETE FROM'))).toBe(false);
});
it.each([true, undefined])('does not purge when a reference exists or lookup is uncertain (%s)', async present => {
    q.mockResolvedValueOnce(result([job])).mockResolvedValueOnce(result([{ attempts: 1 }]))
        .mockResolvedValueOnce(result(present === undefined ? [] : [{ present }]))
        .mockResolvedValueOnce(result([{ pending: '1' }]));
    await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
    expect(purge).not.toHaveBeenCalled();
});
it('does not delete a job claimed by another worker', async () => {
    q.mockResolvedValueOnce(result([job])).mockResolvedValueOnce(result())
        .mockResolvedValueOnce(result([{ pending: '1' }]));
    await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
    expect(purge).not.toHaveBeenCalled();
});
it('refuses non-canonical keys instead of deleting a different basename', async () => {
    q.mockResolvedValueOnce(result([{ ...job, storage_key: '../final.png' }]))
        .mockResolvedValueOnce(result([{ attempts: 1 }])).mockResolvedValueOnce(result([{ pending: '1' }]));
    await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
    expect(purge).not.toHaveBeenCalled();
});

it('does not acknowledge a job whose attempt claim was superseded', async () => {
    q.mockResolvedValueOnce(result([job])).mockResolvedValueOnce(result([{ attempts: 2 }]))
        .mockResolvedValueOnce(result([{ present: false }])).mockResolvedValueOnce(result())
        .mockResolvedValueOnce(result([{ pending: '1' }]));
    await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
    expect(q.mock.calls[3][1]).toEqual(['upload-1', 2]);
});
