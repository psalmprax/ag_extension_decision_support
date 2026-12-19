import { Client } from 'pg';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const schema = 'relationship_gaps_' + randomUUID().replace(/-/g, '');
const migration = readFileSync(resolve(__dirname, '../../prisma/migrations/20270111100000_reconcile_legacy_relationship_gaps/migration.sql'), 'utf8')
    .replace(/\bpublic\b/g, schema);
const preflight = readFileSync(resolve(__dirname, '../../../../../scripts/relationship-gap-preflight.sql'), 'utf8')
    .replace(/\bpublic\b/g, schema);

(url ? describe : describe.skip)('legacy relationship migration', () => {
    let client: Client;
    beforeAll(async () => {
        client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
        await client.connect();
    });
    beforeEach(async () => {
        await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE;
            CREATE SCHEMA ${schema}; SET search_path = ${schema}, pg_catalog;
            CREATE TABLE users (id uuid PRIMARY KEY);
            CREATE TABLE farmers (id uuid PRIMARY KEY);
            CREATE TABLE sms_history (sender_id uuid, farmer_id uuid);
            CREATE TABLE outreach_messages (farmer_id uuid);
            CREATE TABLE transaction_submissions (verified_by uuid);
            CREATE TABLE shares (created_by uuid);
            CREATE TABLE soil_lab_results (field_id uuid);`);
    });
    afterAll(async () => {
        if (!client) return;
        try {
            await client.query('ROLLBACK');
            await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        } finally { await client.end(); }
    });
    async function apply() {
        try {
            await client.query(migration);
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
    }
    async function counts() {
        const { rows } = await client.query<{ fks: number; indexes: number }>(`
            SELECT (SELECT count(*)::int FROM pg_constraint WHERE connamespace = '${schema}'::regnamespace AND contype='f') AS fks,
                   (SELECT count(*)::int FROM pg_indexes WHERE schemaname = '${schema}' AND indexname LIKE '%_idx') AS indexes`);
        return rows[0];
    }
    it('repairs absent relationships and indexes, preserves rows and accepts a replay', async () => {
        const id = randomUUID();
        await client.query('INSERT INTO users VALUES ($1)', [id]);
        await client.query('INSERT INTO shares VALUES ($1)', [id]);
        await client.query(preflight);
        await apply();
        expect(await counts()).toEqual({ fks: 5, indexes: 6 });
        expect((await client.query('SELECT created_by FROM shares')).rows).toEqual([{ created_by: id }]);
        await apply();
        expect(await counts()).toEqual({ fks: 5, indexes: 6 });
        await client.query('DELETE FROM users WHERE id=$1', [id]);
        expect((await client.query('SELECT created_by FROM shares')).rows).toEqual([{ created_by: null }]);
        await expect(client.query('INSERT INTO shares VALUES ($1)', [id])).rejects.toMatchObject({ code: '23503' });
    });
    it('rolls back every repair rather than silently erasing an orphan', async () => {
        const orphan = randomUUID();
        await client.query('INSERT INTO shares VALUES ($1)', [orphan]);
        await expect(apply()).rejects.toMatchObject({ code: '23503' });
        expect(await counts()).toEqual({ fks: 0, indexes: 0 });
        expect((await client.query('SELECT created_by FROM shares')).rows).toEqual([{ created_by: orphan }]);
    });
    it('refuses a conflicting existing foreign key or index without changing the others', async () => {
        await client.query('ALTER TABLE shares ADD CONSTRAINT shares_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE');
        await expect(apply()).rejects.toThrow('Unexpected relationship definition');
        expect(await counts()).toEqual({ fks: 1, indexes: 0 });
        await client.query('ALTER TABLE shares DROP CONSTRAINT shares_created_by_fkey');
        await client.query('CREATE INDEX sms_history_sender_id_idx ON sms_history(farmer_id)');
        await expect(apply()).rejects.toThrow('Unexpected index definition');
        expect(await counts()).toEqual({ fks: 0, indexes: 1 });
    });
});
