import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { query } from '@/services/databaseService';
import { purgeStoredUpload } from '@/services/uploadService';
import { reconcileDeletedUploads } from '@/services/uploadDeletionLedger';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/services/uploadService', () => ({ purgeStoredUpload: jest.fn() }));

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const schema = `upload_deletion_test_${process.pid}`;
const owner = '11111111-1111-4111-8111-111111111111';
const upload = '22222222-2222-4222-8222-222222222222';

(url ? describe : describe.skip)('independent upload deletion ledger on PostgreSQL', () => {
    let client: Client;
    beforeAll(async () => {
        client = new Client({ connectionString: url });
        await client.connect();
        await client.query(`CREATE SCHEMA ${schema}`);
        await client.query(`SET search_path TO ${schema}, public`);
        await client.query(`
            CREATE TABLE users (id uuid PRIMARY KEY);
            CREATE TABLE upload_records (
                id uuid PRIMARY KEY,
                owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                storage_key varchar(255) NOT NULL UNIQUE,
                direct_staging_key varchar(255) UNIQUE,
                created_at timestamp NOT NULL DEFAULT NOW()
            );
        `);
        await client.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261220100000_upload_deletion_ledger/migration.sql'), 'utf8'));
        jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
            const result = await client.query(sql, params);
            return { rows: result.rows, rowCount: result.rowCount ?? 0 };
        }) as typeof query);
    });
    beforeEach(async () => {
        jest.clearAllMocks();
        jest.mocked(purgeStoredUpload).mockResolvedValue(undefined);
        await client.query('TRUNCATE upload_records, users, upload_deletion_jobs');
        await client.query('INSERT INTO users VALUES ($1)', [owner]);
        await client.query(`INSERT INTO upload_records VALUES ($1,$2,'final.png','direct-staging-a.png',NOW() - INTERVAL '2 hours')`, [upload, owner]);
    });
    afterAll(async () => {
        if (client) {
            await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await client.end();
        }
    });
    it('survives owner cascade and retries a failed purge after the upload row disappears', async () => {
        await client.query('DELETE FROM users WHERE id=$1', [owner]);
        expect((await client.query('SELECT COUNT(*)::int AS n FROM upload_records')).rows[0].n).toBe(0);
        const jobs = await client.query('SELECT upload_id, storage_key, staging_key FROM upload_deletion_jobs');
        expect(jobs.rows).toEqual([{ upload_id: upload, storage_key: 'final.png', staging_key: 'direct-staging-a.png' }]);
        jest.mocked(purgeStoredUpload).mockRejectedValueOnce(new Error('storage unavailable'));
        await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
        await client.query("UPDATE upload_deletion_jobs SET attempted_at=NOW() - INTERVAL '6 minutes'");
        await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 1, pending: 0 });
        expect(jest.mocked(purgeStoredUpload)).toHaveBeenLastCalledWith('direct-staging-a.png');
    });
    it('rolls back the deletion intent together with an aborted account deletion', async () => {
        await client.query('BEGIN');
        await client.query('DELETE FROM users WHERE id=$1', [owner]);
        await client.query('ROLLBACK');
        expect((await client.query('SELECT COUNT(*)::int AS n FROM upload_records')).rows[0].n).toBe(1);
        expect((await client.query('SELECT COUNT(*)::int AS n FROM upload_deletion_jobs')).rows[0].n).toBe(0);
    });
    it('defers recent upload keys and blocks a job if its key becomes referenced again', async () => {
        await client.query('UPDATE upload_records SET created_at=NOW()');
        await client.query('DELETE FROM upload_records WHERE id=$1', [upload]);
        await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
        await client.query("UPDATE upload_deletion_jobs SET not_before=NOW() - INTERVAL '1 minute'");
        await client.query(`INSERT INTO upload_records VALUES ($1,$2,'final.png',NULL,NOW())`, [upload, owner]);
        await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
        expect(purgeStoredUpload).not.toHaveBeenCalled();
    });
    it('fails closed when a reused upload identity would overwrite a pending deletion intent', async () => {
        await client.query('DELETE FROM upload_records WHERE id=$1', [upload]);
        await client.query(`INSERT INTO upload_records VALUES ($1,$2,'different.png',NULL,NOW())`, [upload, owner]);
        await expect(client.query('DELETE FROM upload_records WHERE id=$1', [upload]))
            .rejects.toMatchObject({ code: '23505' });
        expect((await client.query('SELECT storage_key FROM upload_records WHERE id=$1', [upload])).rows)
            .toEqual([{ storage_key: 'different.png' }]);
        expect((await client.query('SELECT storage_key FROM upload_deletion_jobs WHERE upload_id=$1', [upload])).rows)
            .toEqual([{ storage_key: 'final.png' }]);
        expect(purgeStoredUpload).not.toHaveBeenCalled();
    });

});
