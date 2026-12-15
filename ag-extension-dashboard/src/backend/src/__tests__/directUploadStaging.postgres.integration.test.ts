import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client, Pool, type PoolClient } from 'pg';
import { query, withTransaction } from '@/services/databaseService';
import { objectStorage } from '@/services/objectStorageService';
import { scanForStorage } from '@/services/malwareScanService';
import { createDirectUploadPresign, confirmDirectUpload, saveUpload, cleanupExpiredStagedUploads } from '@/services/uploadService';
import { reconcilePromotionIntents } from '@/services/uploadPromotionIntents';

jest.mock('@/services/databaseService', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('@/services/malwareScanService', () => ({ scanForStorage: jest.fn() }));
jest.mock('@/services/objectStorageService', () => ({
    objectStorage: {
        getConfig: jest.fn(), getPresignedUploadUrl: jest.fn(), readDirectStagingObject: jest.fn(),
        putObject: jest.fn(), deleteObject: jest.fn(), isCloudConfigured: jest.fn(),
    },
}));

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const schema = `direct_upload_test_${process.pid}`;
const tenantA = '11111111-1111-4111-8111-111111111111';
const tenantB = '22222222-2222-4222-8222-222222222222';
const owner = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const farmer = '55555555-5555-4555-8555-555555555555';
const content = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const storage = jest.mocked(objectStorage);
const scan = jest.mocked(scanForStorage);

(url ? describe : describe.skip)('direct upload scope and activation on PostgreSQL', () => {
    let admin: Client;
    let pool: Pool;
    beforeAll(async () => {
        admin = new Client({ connectionString: url });
        await admin.connect();
        await admin.query(`CREATE SCHEMA ${schema}`);
        pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 4 });
        await pool.query(`
            CREATE TABLE users (
                id uuid PRIMARY KEY, tenant_id uuid, role varchar(50), region varchar(100),
                is_active boolean, is_demo boolean, is_system_admin boolean
            );
            CREATE TABLE farmers (
                id uuid PRIMARY KEY, tenant_id uuid, assigned_officer_id uuid, user_id uuid,
                region varchar(100), is_active boolean, is_demo boolean
            );
            CREATE TABLE upload_records (
                id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid,
                owner_user_id uuid NOT NULL, farmer_id uuid, storage_key varchar(255) UNIQUE,
                original_name varchar(255), mime_type varchar(120), size_bytes integer,
                sha256 char(64), status varchar(20) DEFAULT 'active', scan_status varchar(20),
                scan_attempted_at timestamp, created_at timestamp DEFAULT NOW(), deleted_at timestamp
            );
        `);
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261218100000_direct_upload_staging/migration.sql'), 'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261219100000_upload_erasure_retry/migration.sql'), 'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261220100000_upload_deletion_ledger/migration.sql'), 'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261221100000_upload_key_non_reuse/migration.sql'), 'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261222100000_upload_client_write_barrier/migration.sql'), 'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261223100000_upload_promotion_intents/migration.sql'), 'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261224100000_standard_upload_intents/migration.sql'), 'utf8'));
        jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
            const result = await pool.query(sql, params);
            return { rows: result.rows, rowCount: result.rowCount ?? 0 };
        }) as typeof query);
        jest.mocked(withTransaction).mockImplementation(async <T>(run: (client: PoolClient) => Promise<T>, onCommitAttempt?: () => void): Promise<T> => {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const result = await run(client);
                onCommitAttempt?.();
                await client.query('COMMIT');
                return result;
            } catch (error) {
                await client.query('ROLLBACK');
                throw error;
            } finally { client.release(); }
        });
    });
    beforeEach(async () => {
        jest.clearAllMocks();
        await pool.query('TRUNCATE upload_records, farmers, users, upload_deletion_jobs, upload_object_keys, upload_client_write_barriers, upload_promotion_intents');
        await pool.query(`INSERT INTO users VALUES
            ($1,$2,'extension_officer','north',true,false,false),
            ($3,$2,'extension_officer','north',true,false,false)`, [owner, tenantA, other]);
        await pool.query(`INSERT INTO farmers VALUES ($1,$2,$3,NULL,'north',true,false)`, [farmer, tenantA, owner]);
        storage.getConfig.mockReturnValue({ publicUrl: undefined } as ReturnType<typeof objectStorage.getConfig>);
        storage.getPresignedUploadUrl.mockResolvedValue('https://private-storage.example/signed-put');
        storage.readDirectStagingObject.mockResolvedValue(content);
        storage.putObject.mockResolvedValue({} as Awaited<ReturnType<typeof objectStorage.putObject>>);
        storage.deleteObject.mockResolvedValue(undefined);
        storage.isCloudConfigured.mockReturnValue(true);
        scan.mockResolvedValue('clean');
    });
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });
    async function reserve() {
        return createDirectUploadPresign({ originalName: 'field.png', mimeType: 'image/png',
            sizeBytes: content.length, ownerUserId: owner, farmerId: farmer });
    }
    it('denies a former officer and a transferred account before reading staged bytes', async () => {
        const { storageKey } = await reserve();
        await pool.query('UPDATE farmers SET assigned_officer_id=$1 WHERE id=$2', [other, farmer]);
        await expect(confirmDirectUpload(storageKey, owner)).rejects.toThrow('expired or not owned');
        await pool.query('UPDATE farmers SET assigned_officer_id=$1 WHERE id=$2', [owner, farmer]);
        await pool.query('UPDATE users SET tenant_id=$1 WHERE id=$2', [tenantB, owner]);
        await expect(confirmDirectUpload(storageKey, owner)).rejects.toThrow('expired or not owned');
        expect(storage.readDirectStagingObject).not.toHaveBeenCalled();
    });
    it('denies a tenant admin outside their organisation, but permits the explicitly designated system admin', async () => {
        await pool.query("UPDATE users SET role='admin' WHERE id=$1", [owner]);
        await pool.query('UPDATE farmers SET tenant_id=$1 WHERE id=$2', [tenantB, farmer]);
        await expect(reserve()).rejects.toThrow('not authorized');
        await pool.query('UPDATE users SET is_system_admin=true WHERE id=$1', [owner]);
        const reservation = await reserve();
        expect(reservation.storageKey).toMatch(/^direct-staging-/);
    });
    it('rechecks scope after scanning when farmer assignment changed during confirmation', async () => {
        const { storageKey } = await reserve();
        scan.mockImplementationOnce(async () => {
            await pool.query('UPDATE farmers SET assigned_officer_id=$1 WHERE id=$2', [other, farmer]);
            return 'clean';
        });
        await expect(confirmDirectUpload(storageKey, owner)).rejects.toThrow('no longer pending');
        const result = await pool.query('SELECT status, storage_key FROM upload_records');
        expect(result.rows).toEqual([{ status: 'pending', storage_key: storageKey }]);
        expect(storage.putObject).not.toHaveBeenCalled();
        expect(storage.deleteObject).not.toHaveBeenCalled();
    });
    it('activates one final key with competing confirmations, then refuses replay after revocation', async () => {
        const { storageKey } = await reserve();
        let entrants = 0;
        let release!: () => void;
        const barrier = new Promise<void>(resolve => { release = resolve; });
        storage.readDirectStagingObject.mockImplementation(async () => {
            entrants += 1;
            if (entrants === 2) release();
            await barrier;
            return content;
        });
        let writes = 0;
        let releaseWrites!: () => void;
        const writeBarrier = new Promise<void>(resolve => { releaseWrites = resolve; });
        storage.putObject.mockImplementation(async () => {
            if (++writes === 2) releaseWrites();
            await writeBarrier;
            return {} as Awaited<ReturnType<typeof objectStorage.putObject>>;
        });
        const [first, second] = await Promise.all([
            confirmDirectUpload(storageKey, owner), confirmDirectUpload(storageKey, owner),
        ]);
        expect(first.storageKey).toBe(second.storageKey);
        expect(first.storageKey).not.toBe(storageKey);
        const { rows } = await pool.query('SELECT status, storage_key, direct_staging_key, scan_status FROM upload_records');
        expect(rows).toEqual([{ status: 'active', storage_key: first.storageKey, direct_staging_key: storageKey, scan_status: 'clean' }]);
        expect(storage.putObject).toHaveBeenCalledTimes(2);
        const registered = await pool.query('SELECT storage_key FROM upload_object_keys ORDER BY storage_key');
        const attemptedKeys = storage.putObject.mock.calls.map(call => call[0].key);
        expect(registered.rows.map(row => row.storage_key).sort()).toEqual([storageKey, ...attemptedKeys].sort());
        const unused = attemptedKeys.find(key => key !== first.storageKey);
        expect((await pool.query('SELECT final_key, state FROM upload_promotion_intents')).rows)
            .toEqual([{ final_key: unused, state: 'purge_pending' }]);
        storage.deleteObject.mockRejectedValueOnce(new Error('storage offline'));
        await expect(reconcilePromotionIntents()).resolves.toEqual({ purged: 0, pending: 1 });
        await pool.query("UPDATE upload_promotion_intents SET attempted_at=NOW() - INTERVAL '6 minutes'");
        await expect(reconcilePromotionIntents()).resolves.toEqual({ purged: 1, pending: 0 });
        expect(storage.deleteObject).toHaveBeenCalledWith(unused, { strict: true });
        expect(storage.deleteObject).not.toHaveBeenCalledWith(first.storageKey, expect.anything());
        await pool.query('UPDATE users SET is_active=false WHERE id=$1', [owner]);
        await expect(confirmDirectUpload(storageKey, owner)).rejects.toThrow('expired or not owned');
    });
    async function seedAlmostFull() {
        const quota = Number(process.env.UPLOAD_QUOTA_MB || 500) * 1024 * 1024;
        await pool.query(`INSERT INTO upload_records (owner_user_id, storage_key, size_bytes, status)
            VALUES ($1,'existing.png',$2,'active')`, [owner, quota - content.length]);
    }
    it('serializes competing direct reservations at the account quota boundary', async () => {
        await seedAlmostFull();
        let entrants = 0;
        let release!: () => void;
        const barrier = new Promise<void>(resolve => { release = resolve; });
        const sign = async () => {
            if (++entrants === 2) release();
            await barrier;
            return 'https://private-storage.example/signed-put';
        };
        storage.getPresignedUploadUrl.mockImplementationOnce(sign).mockImplementationOnce(sign);
        const results = await Promise.allSettled([reserve(), reserve()]);
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.find(result => result.status === 'rejected');
        expect(rejected).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('Storage quota exceeded') }) });
        expect((await pool.query("SELECT COUNT(*)::int AS count FROM upload_records WHERE status='pending'")).rows[0].count).toBe(1);
    });
    it('shares the quota lock between standard uploads and direct reservations', async () => {
        await seedAlmostFull();
        const results = await Promise.allSettled([
            reserve(),
            saveUpload({ buffer: content, originalName: 'field.png', mimeType: 'image/png', ownerUserId: owner, farmerId: farmer }),
        ]);
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        expect(results.find(result => result.status === 'rejected')).toMatchObject({
            status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('Storage quota exceeded') }),
        });
        const quota = Number(process.env.UPLOAD_QUOTA_MB || 500) * 1024 * 1024;
        expect(Number((await pool.query('SELECT SUM(size_bytes) AS used FROM upload_records')).rows[0].used)).toBe(quota);
        expect(storage.putObject).toHaveBeenCalledTimes(results[1].status === 'fulfilled' ? 1 : 0);
        expect(storage.deleteObject).not.toHaveBeenCalled();
    });

    it('tracks standard writes before storage and defers erasure while a PUT is active', async () => {
        let entered!: () => void;
        let release!: () => void;
        const started = new Promise<void>(resolve => { entered=resolve; });
        const blocked = new Promise<void>(resolve => { release=resolve; });
        storage.putObject.mockImplementationOnce(async () => {
            entered();
            await blocked;
            return {} as Awaited<ReturnType<typeof objectStorage.putObject>>;
        });
        const saving = saveUpload({ buffer: content, originalName:'field.png', mimeType:'image/png', ownerUserId:owner, farmerId:farmer });
        const outcome = expect(saving).rejects.toThrow('no longer authorized');
        await started;
        try {
            const rows = await pool.query("SELECT u.status,p.kind,p.state FROM upload_records u JOIN upload_promotion_intents p ON p.upload_id=u.id");
            expect(rows.rows).toEqual([{ status:'server_pending', kind:'standard', state:'writing' }]);
            await pool.query("UPDATE upload_records SET status='deletion_pending'");
            await expect(reconcilePromotionIntents()).resolves.toEqual({ purged:0,pending:1 });
            expect(storage.deleteObject).not.toHaveBeenCalled();
        } finally { release(); }
        await outcome;
        storage.deleteObject.mockRejectedValueOnce(new Error('storage offline'));
        await expect(reconcilePromotionIntents()).resolves.toEqual({ purged:0,pending:1 });
        expect((await pool.query('SELECT status FROM upload_records')).rows).toEqual([{status:'deletion_pending'}]);
        await pool.query("UPDATE upload_promotion_intents SET attempted_at=NOW() - INTERVAL '6 minutes'");
        await expect(reconcilePromotionIntents()).resolves.toEqual({ purged:1,pending:0 });
        expect((await pool.query("SELECT status,purge_confirmed_at IS NOT NULL AS confirmed FROM upload_records")).rows)
            .toEqual([{ status:'deleted', confirmed:true }]);
    });

    it('keeps an ambiguous standard write until ownership and quiescence are verified', async () => {
        storage.putObject.mockRejectedValueOnce(new Error('ambiguous storage acknowledgement'));
        await expect(saveUpload({buffer:content,originalName:'field.png',mimeType:'image/png',ownerUserId:owner,farmerId:farmer})).rejects.toThrow('ambiguous');
        const key=storage.putObject.mock.calls[0][0].key;
        expect((await pool.query('SELECT status FROM upload_records')).rows).toEqual([{status:'server_pending'}]);
        await expect(reconcilePromotionIntents()).resolves.toEqual({purged:0,pending:1});
        await pool.query("INSERT INTO upload_client_write_barriers(storage_key,evidence_reference,orphan_purge_authorized) VALUES ($1,'fixture: ownership and write fence verified',true)",[key]);
        await expect(reconcilePromotionIntents()).resolves.toEqual({purged:1,pending:0});
        expect((await pool.query('SELECT status FROM upload_records')).rows).toEqual([{status:'deleted'}]);
    });

    it('tracks ambiguous PUTs before storage and blocks expiry until the intent is reconciled', async () => {
        const { storageKey } = await reserve();
        storage.putObject.mockRejectedValueOnce(new Error('ambiguous storage acknowledgement'));
        await expect(confirmDirectUpload(storageKey, owner)).rejects.toThrow('ambiguous storage acknowledgement');
        const finalKey = storage.putObject.mock.calls[0][0].key;
        expect((await pool.query('SELECT final_key,state FROM upload_promotion_intents')).rows)
            .toEqual([{ final_key: finalKey, state: 'writing' }]);
        await pool.query("UPDATE upload_records SET created_at=NOW() - INTERVAL '2 hours'");
        await pool.query("INSERT INTO upload_client_write_barriers(storage_key,evidence_reference) VALUES ($1,'fixture: staging fence verified')", [storageKey]);
        await expect(cleanupExpiredStagedUploads()).resolves.toBe(0);
        await expect(reconcilePromotionIntents()).resolves.toEqual({ purged: 0, pending: 1 });
        expect(storage.deleteObject).not.toHaveBeenCalled();
        await pool.query("INSERT INTO upload_client_write_barriers(storage_key,evidence_reference,orphan_purge_authorized) VALUES ($1,'fixture: final writer fenced and object ownership verified',true)", [finalKey]);
        await expect(reconcilePromotionIntents()).resolves.toEqual({ purged: 1, pending: 0 });
        await expect(cleanupExpiredStagedUploads()).resolves.toBe(1);
    });

    it('does not reclaim expired reservations without verified write quiescence', async () => {
        const { storageKey } = await reserve();
        await pool.query("UPDATE upload_records SET created_at=NOW() - INTERVAL '2 hours'");
        await expect(cleanupExpiredStagedUploads()).resolves.toBe(0);
        expect(storage.deleteObject).not.toHaveBeenCalled();
        await pool.query(`INSERT INTO upload_client_write_barriers(storage_key,evidence_reference)
            VALUES ($1,'fixture: provider write fence verified')`, [storageKey]);
        await expect(cleanupExpiredStagedUploads()).resolves.toBe(1);
        expect(storage.deleteObject).toHaveBeenCalledWith(storageKey, { strict: true });
        expect((await pool.query("SELECT status, purge_confirmed_at IS NOT NULL AS confirmed FROM upload_records")).rows)
            .toEqual([{ status: 'deleted', confirmed: true }]);
    });

    it('rotates failed expiry attempts and preserves quota until deletion succeeds', async () => {
        const first = await reserve();
        const second = await reserve();
        await pool.query("UPDATE upload_records SET created_at=NOW() - INTERVAL '2 hours'");
        await pool.query("UPDATE upload_records SET created_at=NOW() - INTERVAL '3 hours' WHERE storage_key=$1", [first.storageKey]);
        await pool.query(`INSERT INTO upload_client_write_barriers(storage_key,evidence_reference)
            VALUES ($1,'fixture: fence verified'),($2,'fixture: fence verified')`, [first.storageKey, second.storageKey]);
        storage.deleteObject.mockRejectedValueOnce(new Error('storage offline'));
        await expect(cleanupExpiredStagedUploads(1)).resolves.toBe(0);
        await expect(cleanupExpiredStagedUploads(1)).resolves.toBe(1);
        expect(storage.deleteObject.mock.calls.map(call => call[0])).toEqual([first.storageKey, second.storageKey]);
        expect((await pool.query("SELECT status, purge_confirmed_at IS NOT NULL AS confirmed FROM upload_records WHERE storage_key=$1", [first.storageKey])).rows)
            .toEqual([{ status: 'pending', confirmed: false }]);
    });

    it('does not insert linked media after farmer anonymisation', async () => {
        await pool.query('UPDATE farmers SET is_active=false WHERE id=$1', [farmer]);
        await expect(reserve()).rejects.toThrow('farmer is no longer active');
        await expect(saveUpload({ buffer: content, originalName: 'field.png', mimeType: 'image/png', ownerUserId: owner, farmerId: farmer }))
            .rejects.toThrow('farmer is no longer active');
        expect((await pool.query('SELECT COUNT(*)::int AS count FROM upload_records')).rows[0].count).toBe(0);
        expect(storage.putObject).not.toHaveBeenCalled();
        expect(storage.deleteObject).not.toHaveBeenCalled();
    });

});
