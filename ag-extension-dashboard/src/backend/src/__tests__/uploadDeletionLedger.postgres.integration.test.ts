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
                created_at timestamp NOT NULL DEFAULT NOW(),
                status varchar(20) NOT NULL DEFAULT 'active'
            );
        `);
        await client.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261220100000_upload_deletion_ledger/migration.sql'), 'utf8'));
        await client.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261221100000_upload_key_non_reuse/migration.sql'), 'utf8'));
        await client.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261222100000_upload_client_write_barrier/migration.sql'), 'utf8'));
        await client.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261223100000_upload_promotion_intents/migration.sql'), 'utf8'));
        await client.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261224100000_standard_upload_intents/migration.sql'), 'utf8'));
        jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
            const result = await client.query(sql, params);
            return { rows: result.rows, rowCount: result.rowCount ?? 0 };
        }) as typeof query);
    });
    beforeEach(async () => {
        jest.clearAllMocks();
        jest.mocked(purgeStoredUpload).mockResolvedValue(undefined);
        await client.query('TRUNCATE upload_records, users, upload_deletion_jobs, upload_object_keys, upload_client_write_barriers, upload_promotion_intents');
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
        await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
        expect(purgeStoredUpload).not.toHaveBeenCalled();
        await client.query("INSERT INTO upload_client_write_barriers(storage_key,evidence_reference) VALUES ('direct-staging-a.png','fixture: fence verified')");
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
    it('defers recent keys and prevents reuse even after deletion acknowledgement', async () => {
        await client.query('UPDATE upload_records SET created_at=NOW()');
        await client.query('DELETE FROM upload_records WHERE id=$1', [upload]);
        await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
        await expect(client.query(`INSERT INTO upload_records VALUES ($1,$2,'final.png',NULL,NOW())`, [upload, owner]))
            .rejects.toMatchObject({ code: '23505' });
        await client.query("UPDATE upload_deletion_jobs SET not_before=NOW() - INTERVAL '1 minute'");
        await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
        expect(purgeStoredUpload).not.toHaveBeenCalled();
        // Simulate the passage of the independent minimum barrier time in the fixture only.
        await client.query("UPDATE upload_deletion_jobs SET client_write_not_before=NOW() - INTERVAL '1 minute'");
        await client.query("INSERT INTO upload_client_write_barriers(storage_key,evidence_reference) VALUES ('direct-staging-a.png','fixture: fence verified')");
        await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 1, pending: 0 });
        await expect(client.query(`INSERT INTO upload_records VALUES ($1,$2,'direct-staging-a.png',NULL,NOW())`, [upload, owner]))
            .rejects.toMatchObject({ code: '23505' });
        expect((await client.query('SELECT COUNT(*)::int AS n FROM upload_object_keys')).rows[0].n).toBe(2);
    });
    it('still blocks inconsistent ledger jobs referencing a live record', async () => {
        await client.query(`INSERT INTO upload_deletion_jobs (upload_id,storage_key,not_before)
            VALUES ($1,'final.png',NOW() - INTERVAL '1 minute')`, [upload]);
        await expect(reconcileDeletedUploads()).resolves.toEqual({ purged: 0, pending: 1 });
        expect(purgeStoredUpload).not.toHaveBeenCalled();
    });
    it('rejects cross-column reuse, key rewrites and staging identity changes', async () => {
        const second = '33333333-3333-4333-8333-333333333333';
        await expect(client.query(`INSERT INTO upload_records VALUES ($1,$2,'unused.png','final.png',NOW())`, [second, owner]))
            .rejects.toMatchObject({ code: '23505' });
        await expect(client.query("UPDATE upload_records SET storage_key='rewritten.png' WHERE id=$1", [upload]))
            .rejects.toMatchObject({ code: '23514' });
        await expect(client.query("UPDATE upload_records SET direct_staging_key=NULL WHERE id=$1", [upload]))
            .rejects.toMatchObject({ code: '23514' });
        expect((await client.query("SELECT COUNT(*)::int AS n FROM upload_object_keys WHERE storage_key='unused.png'")).rows[0].n).toBe(0);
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

    it.each([false, true])('backfills legacy keys transactionally (cross-record collision: %s)', async collision => {
        // Use an isolated, pre-migration schema, not the already-migrated fixture.
        const legacy = `${schema}_backfill`;
        const second = '33333333-3333-4333-8333-333333333333';
        await client.query(`CREATE SCHEMA ${legacy}`);
        try {
            await client.query(`SET search_path TO ${legacy}, public`);
            await client.query(`
                CREATE TABLE upload_records (
                    id uuid PRIMARY KEY, storage_key varchar(255) NOT NULL UNIQUE,
                    direct_staging_key varchar(255) UNIQUE,
                    created_at timestamp NOT NULL DEFAULT NOW(),
                    status varchar(20) NOT NULL DEFAULT 'active'
                );
            `);
            await client.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261220100000_upload_deletion_ledger/migration.sql'), 'utf8'));
            await client.query(`INSERT INTO upload_records (id,storage_key,direct_staging_key,status)
                VALUES ($1,'direct-staging-a.png','direct-staging-a.png','pending')`, [upload]);
            if (collision) {
                // Both existing column-specific UNIQUE constraints accept this
                // legacy data, but the new cross-role registry must reject it.
                await client.query(`UPDATE upload_records SET storage_key='legacy-a.png',status='active' WHERE id=$1`, [upload]);
            }
            await client.query(`INSERT INTO upload_records (id,storage_key,direct_staging_key)
                VALUES ($1,$2,'direct-staging-b.png')`, [second, collision ? 'direct-staging-a.png' : 'final-b.png']);
            const migration = readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261221100000_upload_key_non_reuse/migration.sql'), 'utf8');
            if (collision) {
                await expect(client.query(migration)).rejects.toMatchObject({ code: '23505' });
                await client.query('ROLLBACK');
                const registry = await client.query('SELECT to_regclass($1) AS registry', [`${legacy}.upload_object_keys`]);
                expect(registry.rows[0].registry).toBeNull();
                expect((await client.query('SELECT COUNT(*)::int AS n FROM upload_records')).rows[0].n).toBe(2);
            } else {
                await client.query(migration);
                const keys = await client.query('SELECT storage_key FROM upload_object_keys ORDER BY storage_key');
                expect(keys.rows.map(row => row.storage_key)).toEqual(['direct-staging-a.png', 'direct-staging-b.png', 'final-b.png']);
            }
        } finally {
            // Recover from any failed migration before restoring the fixture.
            await client.query('ROLLBACK');
            await client.query(`SET search_path TO ${schema}, public`);
            await client.query(`DROP SCHEMA ${legacy} CASCADE`);
        }
    });

});
