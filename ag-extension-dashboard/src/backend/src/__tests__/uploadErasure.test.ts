import { query } from '@/services/databaseService';
import { purgeStoredUpload } from '@/services/uploadService';
import { reconcileUploadErasure } from '@/services/uploadErasure';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/services/uploadService', () => ({ purgeStoredUpload: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));

const q = jest.mocked(query);
const purge = jest.mocked(purgeStoredUpload);
const record = { id: 'upload-1', storage_key: 'final.png', direct_staging_key: 'direct-staging-source.png' };

beforeEach(() => { jest.resetAllMocks(); purge.mockResolvedValue(undefined); });

it('retains the pending record until both final and staging object deletions succeed', async () => {
    q.mockResolvedValueOnce({ rows: [record], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ pending: '0' }], rowCount: 1 });
    await expect(reconcileUploadErasure()).resolves.toEqual({ purged: 1, pending: 0 });
    expect(q.mock.calls[0][0]).toContain('upload_client_write_barriers');
    expect(q.mock.calls[0][0]).toContain("b.verified_at >= upload_records.created_at + INTERVAL '1 hour'");
    expect(purge.mock.calls).toEqual([['final.png'], ['direct-staging-source.png']]);
    expect(q.mock.calls[2][0]).toContain("status = 'deleted'");
    expect(q.mock.invocationCallOrder[2]).toBeGreaterThan(purge.mock.invocationCallOrder[1]);
});
it('keeps failure pending and retries successfully in a later invocation', async () => {
    q.mockResolvedValueOnce({ rows: [record], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ pending: '1' }], rowCount: 1 });
    purge.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('cloud unavailable'));
    await expect(reconcileUploadErasure()).resolves.toEqual({ purged: 0, pending: 1 });
    expect(q.mock.calls.some(([sql]) => sql.includes('purge_confirmed_at = NOW()'))).toBe(false);
    q.mockResolvedValueOnce({ rows: [record], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ pending: '0' }], rowCount: 1 });
    await expect(reconcileUploadErasure()).resolves.toEqual({ purged: 1, pending: 0 });
});
it('does not report deferred staging records as erased', async () => {
    q.mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [{ pending: '1' }], rowCount: 1 });
    await expect(reconcileUploadErasure({ farmerId: 'farmer-1' })).resolves.toEqual({ purged: 0, pending: 1 });
    expect(purge).not.toHaveBeenCalled();
    expect(q.mock.calls[1][1]).toEqual(['farmer-1']);
});
