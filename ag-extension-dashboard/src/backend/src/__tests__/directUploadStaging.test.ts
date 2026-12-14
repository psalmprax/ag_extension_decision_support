import crypto from 'crypto';
import { query } from '@/services/databaseService';
import { objectStorage } from '@/services/objectStorageService';
import { scanForStorage } from '@/services/malwareScanService';
import { createDirectUploadPresign, confirmDirectUpload, cleanupExpiredStagedUploads, MAX_UPLOAD_BYTES } from '@/services/uploadService';

jest.mock('@/services/databaseService', () => {
    const query = jest.fn();
    return { query, withTransaction: (run: (client: { query: typeof query }) => Promise<unknown>) => run({ query }) };
});
jest.mock('@/services/malwareScanService', () => ({ scanForStorage: jest.fn() }));
jest.mock('@/services/objectStorageService', () => ({
    objectStorage: {
        getConfig: jest.fn(), getPresignedUploadUrl: jest.fn(), readDirectStagingObject: jest.fn(),
        putObject: jest.fn(), deleteObject: jest.fn(), isCloudConfigured: jest.fn(),
    },
}));

const q = jest.mocked(query);
const storage = jest.mocked(objectStorage);
const scan = jest.mocked(scanForStorage);
const staging = 'direct-staging-00000000-0000-4000-8000-000000000001.png';
const content = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
const pending = {
    id: 'upload-1', storage_key: staging, original_name: 'field.png', mime_type: 'image/png',
    size_bytes: content.length, sha256: 'pending', status: 'pending', scan_status: null,
};
const sha = crypto.createHash('sha256').update(content).digest('hex');
const owner = 'owner-1';
const active = (key: string) => ({ ...pending, storage_key: key, sha256: sha, status: 'active', scan_status: 'clean' });
const finalWinner = '00000000-0000-4000-8000-000000000099.png';
const envKeys = ['NODE_ENV', 'DIRECT_UPLOAD_STAGING_ENABLED', 'DIRECT_UPLOAD_PRIVATE_BUCKET_VERIFIED', 'DIRECT_UPLOAD_WRITE_BARRIER_WORKFLOW_VERIFIED'] as const;
const saved = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));

beforeEach(() => {
    jest.resetAllMocks();
    process.env.NODE_ENV = 'test';
    storage.getConfig.mockReturnValue({ publicUrl: undefined } as ReturnType<typeof objectStorage.getConfig>);
    storage.getPresignedUploadUrl.mockResolvedValue('https://private-storage.example/signed-put');
    storage.readDirectStagingObject.mockResolvedValue(content);
    storage.putObject.mockResolvedValue({} as Awaited<ReturnType<typeof objectStorage.putObject>>);
    storage.deleteObject.mockResolvedValue(undefined);
    storage.isCloudConfigured.mockReturnValue(true);
    scan.mockResolvedValue('clean');
});
afterEach(() => {
    for (const key of envKeys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
    }
});
function row(value: unknown) { return { rows: value ? [value] : [], rowCount: value ? 1 : 0 }; }

it('issues a short-lived URL for a distinct staging key with a pending reservation and no public URL', async () => {
    q.mockResolvedValueOnce(row({ used: 0 })).mockResolvedValueOnce(row(null))
        .mockResolvedValueOnce(row({ id: owner })).mockResolvedValueOnce(row({ used: 0 }))
        .mockResolvedValueOnce(row({ id: 'upload-1' }));
    const result = await createDirectUploadPresign({ originalName: 'field.png', mimeType: 'image/png', sizeBytes: content.length, ownerUserId: owner });
    expect(result.storageKey).toMatch(/^direct-staging-[a-f0-9-]+\.png$/);
    expect(result.publicUrl).toBeNull();
    expect(storage.getPresignedUploadUrl).toHaveBeenCalledWith({ key: result.storageKey, contentType: 'image/png', expiresInSeconds: 900, contentLength: content.length });
    expect(q.mock.calls[2][0]).toContain('FOR UPDATE');
    expect(q.mock.calls[4][0]).toContain('direct_staging_key');
    expect(q.mock.calls[4][1]).toContain(result.storageKey);
});
it.each([0, NaN, 1.5, MAX_UPLOAD_BYTES + 1])('rejects invalid declared size %s before reservation', async sizeBytes => {
    await expect(createDirectUploadPresign({ originalName: 'field.png', mimeType: 'image/png', sizeBytes, ownerUserId: owner })).rejects.toThrow('File size must be');
    expect(q).not.toHaveBeenCalled();
});
it('does not expose staging through a configured public URL', async () => {
    storage.getConfig.mockReturnValue({ publicUrl: 'https://public.example' } as ReturnType<typeof objectStorage.getConfig>);
    q.mockResolvedValueOnce(row({ used: 0 }));
    await expect(createDirectUploadPresign({ originalName: 'field.png', mimeType: 'image/png', sizeBytes: content.length, ownerUserId: owner })).rejects.toThrow('private object storage');
    expect(storage.getPresignedUploadUrl).not.toHaveBeenCalled();
});
it('requires both explicit production flags and a private URL configuration', async () => {
    process.env.NODE_ENV = 'production';
    process.env.DIRECT_UPLOAD_STAGING_ENABLED = 'true';
    delete process.env.DIRECT_UPLOAD_PRIVATE_BUCKET_VERIFIED;
    await expect(confirmDirectUpload(staging, owner)).rejects.toThrow('temporarily unavailable');
    process.env.DIRECT_UPLOAD_PRIVATE_BUCKET_VERIFIED = 'true';
    delete process.env.DIRECT_UPLOAD_WRITE_BARRIER_WORKFLOW_VERIFIED;
    await expect(confirmDirectUpload(staging, owner)).rejects.toThrow('temporarily unavailable');
    process.env.DIRECT_UPLOAD_WRITE_BARRIER_WORKFLOW_VERIFIED = 'true';
    storage.getConfig.mockReturnValue({ publicUrl: 'https://public.example' } as ReturnType<typeof objectStorage.getConfig>);
    await expect(confirmDirectUpload(staging, owner)).rejects.toThrow('temporarily unavailable');
    expect(q).not.toHaveBeenCalled();
});
it('refuses production direct signing and confirmation with an unisolated evidence role', async () => {
    process.env.NODE_ENV = 'production';
    process.env.DIRECT_UPLOAD_STAGING_ENABLED = 'true';
    process.env.DIRECT_UPLOAD_PRIVATE_BUCKET_VERIFIED = 'true';
    process.env.DIRECT_UPLOAD_WRITE_BARRIER_WORKFLOW_VERIFIED = 'true';
    q.mockResolvedValueOnce(row({ isolated: false })).mockResolvedValueOnce(row({ isolated: false }));
    await expect(createDirectUploadPresign({originalName:'field.png',mimeType:'image/png',sizeBytes:content.length,ownerUserId:owner})).rejects.toThrow('evidence privileges');
    await expect(confirmDirectUpload(staging,owner)).rejects.toThrow('evidence privileges');
    expect(storage.getPresignedUploadUrl).not.toHaveBeenCalled();
    expect(storage.readDirectStagingObject).not.toHaveBeenCalled();
    expect(q.mock.calls[0][0]).toContain('pg_has_role');
});
function mockPromotionReservation() {
    q.mockResolvedValueOnce(row(pending))
        .mockResolvedValueOnce(row({ id: pending.id }))
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 });
}
function mockWritten() { q.mockResolvedValueOnce({ rows: [], rowCount: 1 }); }

it('promotes only the exact scanned bytes to a fresh server key and records its hash', async () => {
    mockPromotionReservation();
    mockWritten();
    q.mockImplementationOnce(async (_sql, params) => row(active(String(params?.[2]))));
    q.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    const result = await confirmDirectUpload(staging, owner);
    expect(result.storageKey).not.toBe(staging);
    expect(result.storageKey).not.toMatch(/^direct-staging-/);
    expect(result.sha256).toBe(sha);
    expect(result.url).toBe('/api/v1/upload/file/' + result.storageKey);
    expect(storage.readDirectStagingObject).toHaveBeenCalledWith(staging, content.length);
    expect(scan).toHaveBeenCalledWith(content);
    expect(storage.putObject).toHaveBeenCalledWith({ key: result.storageKey, buffer: content, contentType: 'image/png', createOnly: true });
    expect(q.mock.calls[1][0]).toContain("status = 'pending'");
    expect(q.mock.calls[2][0]).toContain('INSERT INTO upload_object_keys');
    expect(q.mock.calls[3][0]).toContain('INSERT INTO upload_promotion_intents');
    expect(q.mock.invocationCallOrder[3]).toBeLessThan(storage.putObject.mock.invocationCallOrder[0]);
    expect(q.mock.calls[5][1]).toEqual([staging, owner, result.storageKey, sha]);
    expect(q.mock.calls[6][0]).toContain('DELETE FROM upload_promotion_intents');
    expect(storage.deleteObject).toHaveBeenCalledWith(staging, { strict: true });
    expect(storage.putObject.mock.invocationCallOrder[0]).toBeGreaterThan(scan.mock.invocationCallOrder[0]);
});
it('replays an activated confirmation without reading mutable staging again', async () => {
    q.mockResolvedValueOnce(row(active(finalWinner)));
    await expect(confirmDirectUpload(staging, owner)).resolves.toMatchObject({ storageKey: finalWinner, sha256: sha });
    expect(storage.readDirectStagingObject).not.toHaveBeenCalled();
    expect(storage.putObject).not.toHaveBeenCalled();
});
it('rejects unowned or expired reservations before cloud access', async () => {
    q.mockResolvedValueOnce(row(null));
    await expect(confirmDirectUpload(staging, owner)).rejects.toThrow('expired or not owned');
    expect(q.mock.calls[0][1]).toEqual([staging, owner]);
    expect(storage.readDirectStagingObject).not.toHaveBeenCalled();
});
it.each(['pending', 'skipped'] as const)('never activates a %s scan', async status => {
    q.mockResolvedValueOnce(row(pending));
    scan.mockResolvedValueOnce(status);
    await expect(confirmDirectUpload(staging, owner)).rejects.toThrow('clean malware scan');
    expect(storage.putObject).not.toHaveBeenCalled();
    expect(q).toHaveBeenCalledTimes(1);
});
it('rejects a scanner refusal or changed length without promoting', async () => {
    q.mockResolvedValueOnce(row(pending)).mockResolvedValueOnce(row(pending));
    scan.mockRejectedValueOnce(new Error('infected'));
    await expect(confirmDirectUpload(staging, owner)).rejects.toThrow('infected');
    storage.readDirectStagingObject.mockResolvedValueOnce(Buffer.from('short'));
    await expect(confirmDirectUpload(staging, owner)).rejects.toThrow('declared size');
    expect(storage.putObject).not.toHaveBeenCalled();
});
it('a losing confirmation durably queues only its unused final key and returns the winner', async () => {
    mockPromotionReservation();
    mockWritten();
    q.mockResolvedValueOnce(row(null)).mockResolvedValueOnce({ rows: [], rowCount: 1 }).mockResolvedValueOnce(row(active(finalWinner)));
    await expect(confirmDirectUpload(staging, owner)).resolves.toMatchObject({ storageKey: finalWinner });
    const attempted = storage.putObject.mock.calls[0][0].key;
    expect(attempted).not.toBe(finalWinner);
    expect(q.mock.calls[6][0]).toContain("state='purge_pending'");
    expect(q.mock.calls[6][1]).toEqual([attempted, pending.id]);
    expect(storage.deleteObject).not.toHaveBeenCalled();
});
it('preserves a durable uncertain-write intent and never deletes after conditional refusal', async () => {
    mockPromotionReservation();
    storage.putObject.mockRejectedValueOnce(new Error('Object storage upload failed: PreconditionFailed'));
    await expect(confirmDirectUpload(staging, owner)).rejects.toThrow('PreconditionFailed');
    expect(q).toHaveBeenCalledTimes(4);
    expect(q.mock.calls[3][0]).toContain('INSERT INTO upload_promotion_intents');
    expect(storage.deleteObject).not.toHaveBeenCalled();
});
it('does not delete a potentially committed final object on an ambiguous database failure', async () => {
    mockPromotionReservation();
    mockWritten();
    q.mockRejectedValueOnce(new Error('connection lost'));
    await expect(confirmDirectUpload(staging, owner)).rejects.toThrow('connection lost');
    expect(storage.putObject).toHaveBeenCalledTimes(1);
    expect(storage.deleteObject).not.toHaveBeenCalled();
});

it('reclaims expired pending staging reservations only after strict deletion', async () => {
    q.mockResolvedValueOnce(row({ id: 'expired', storage_key: staging }))
        .mockResolvedValueOnce({ rows: [], rowCount: 1 }).mockResolvedValueOnce({ rows: [], rowCount: 1 });
    await expect(cleanupExpiredStagedUploads()).resolves.toBe(1);
    expect(q.mock.calls[0][0]).toContain("storage_key = client_write_key");
    expect(q.mock.calls[0][0]).toContain('upload_client_write_barriers');
    expect(q.mock.calls[0][0]).toContain('ORDER BY purge_attempted_at ASC NULLS FIRST');
    expect(storage.deleteObject).toHaveBeenCalledWith(staging, { strict: true });
    expect(q.mock.calls[1][0]).toContain('purge_attempted_at = NOW()');
    expect(q.mock.calls[2][0]).toContain('purge_confirmed_at = NOW()');
    expect(q.mock.invocationCallOrder[2]).toBeGreaterThan(storage.deleteObject.mock.invocationCallOrder[0]);
});
it('does not release quota when cloud cleanup fails or cloud is not configured', async () => {
    q.mockResolvedValueOnce(row({ id: 'expired', storage_key: staging })).mockResolvedValueOnce({ rows: [], rowCount: 1 });
    storage.deleteObject.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(cleanupExpiredStagedUploads()).resolves.toBe(0);
    expect(q).toHaveBeenCalledTimes(2);
    expect(q.mock.calls[1][0]).toContain('purge_attempted_at = NOW()');
    storage.isCloudConfigured.mockReturnValue(false);
    await expect(cleanupExpiredStagedUploads()).resolves.toBe(0);
    expect(q).toHaveBeenCalledTimes(2);
});
