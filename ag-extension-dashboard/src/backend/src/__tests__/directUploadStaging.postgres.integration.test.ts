import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client, Pool } from 'pg';
import { query } from '@/services/databaseService';
import { objectStorage } from '@/services/objectStorageService';
import { scanForStorage } from '@/services/malwareScanService';
import { createDirectUploadPresign, confirmDirectUpload } from '@/services/uploadService';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/services/malwareScanService', () => ({ scanForStorage: jest.fn() }));
jest.mock('@/services/objectStorageService', () => ({
    objectStorage: {
        getConfig: jest.fn(), getPresignedUploadUrl: jest.fn(), readDirectStagingObject: jest.fn(),
        putObject: jest.fn(), deleteObject: jest.fn(),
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
                sha256 char(64), status varchar(20), scan_status varchar(20),
                scan_attempted_at timestamp, created_at timestamp DEFAULT NOW()
            );
        `);
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261218100000_direct_upload_staging/migration.sql'), 'utf8'));
        jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
            const result = await pool.query(sql, params);
            return { rows: result.rows, rowCount: result.rowCount ?? 0 };
        }) as typeof query);
    });
    beforeEach(async () => {
        jest.clearAllMocks();
        await pool.query('TRUNCATE upload_records, farmers, users');
        await pool.query(`INSERT INTO users VALUES
            ($1,$2,'extension_officer','north',true,false,false),
            ($3,$2,'extension_officer','north',true,false,false)`, [owner, tenantA, other]);
        await pool.query(`INSERT INTO farmers VALUES ($1,$2,$3,NULL,'north',true,false)`, [farmer, tenantA, owner]);
        storage.getConfig.mockReturnValue({ publicUrl: undefined } as ReturnType<typeof objectStorage.getConfig>);
        storage.getPresignedUploadUrl.mockResolvedValue('https://private-storage.example/signed-put');
        storage.readDirectStagingObject.mockResolvedValue(content);
        storage.putObject.mockResolvedValue({} as Awaited<ReturnType<typeof objectStorage.putObject>>);
        storage.deleteObject.mockResolvedValue(undefined);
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
        expect(storage.deleteObject).toHaveBeenCalledWith(storage.putObject.mock.calls[0][0].key, { strict: true });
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
        const [first, second] = await Promise.all([
            confirmDirectUpload(storageKey, owner), confirmDirectUpload(storageKey, owner),
        ]);
        expect(first.storageKey).toBe(second.storageKey);
        expect(first.storageKey).not.toBe(storageKey);
        const { rows } = await pool.query('SELECT status, storage_key, direct_staging_key, scan_status FROM upload_records');
        expect(rows).toEqual([{ status: 'active', storage_key: first.storageKey, direct_staging_key: storageKey, scan_status: 'clean' }]);
        expect(storage.putObject).toHaveBeenCalledTimes(2);
        expect(storage.deleteObject).not.toHaveBeenCalledWith(first.storageKey, expect.anything());
        await pool.query('UPDATE users SET is_active=false WHERE id=$1', [owner]);
        await expect(confirmDirectUpload(storageKey, owner)).rejects.toThrow('expired or not owned');
    });
});
