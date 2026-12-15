import { Client } from 'pg';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const sql = readFileSync(resolve(__dirname, '../../../../../scripts/soil-fk-preflight.sql'), 'utf8');
const schema = 'soil_preflight_' + randomUUID().replace(/-/g, '');
const scoped = sql.replace('SET LOCAL search_path = public, pg_catalog;', `SET LOCAL search_path = ${schema}, pg_catalog;`);

(url ? describe : describe.skip)('read-only soil foreign key preflight on PostgreSQL', () => {
    let client: Client;
    beforeAll(async () => {
        client = new Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 15000 });
        await client.connect();
        await client.query(`CREATE SCHEMA ${schema}; SET search_path = ${schema}, pg_catalog;
            CREATE TABLE farmers(id uuid PRIMARY KEY);
            CREATE TABLE fields(id uuid PRIMARY KEY);`);
    });
    beforeEach(async () => {
        await client.query(`DROP TABLE IF EXISTS soil_lab_results;
            CREATE TABLE soil_lab_results (
                farmer_id uuid, field_id uuid,
                CONSTRAINT soil_lab_results_farmer_fkey FOREIGN KEY(farmer_id) REFERENCES farmers(id) ON DELETE SET NULL,
                CONSTRAINT soil_lab_results_field_id_fkey FOREIGN KEY(field_id) REFERENCES fields(id) ON DELETE SET NULL
            )`);
    });
    afterAll(async () => {
        if (!client) return;
        try {
            await client.query('ROLLBACK');
            await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        } finally { await client.end(); }
    });
    async function runPreflight() {
        try {
            await client.query(scoped);
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
    }
    async function constraintNames() {
        const { rows } = await client.query<{ conname: string }>(
            "SELECT conname FROM pg_constraint WHERE conrelid='soil_lab_results'::regclass ORDER BY conname");
        return rows.map(row => row.conname);
    }
    it('passes the post-migration schema without changing constraints', async () => {
        const before = await constraintNames();
        await runPreflight();
        expect(await constraintNames()).toEqual(before);
    });
    it('accepts an equivalent duplicate without deleting it', async () => {
        await client.query('ALTER TABLE soil_lab_results ADD CONSTRAINT soil_lab_results_field_fkey FOREIGN KEY(field_id) REFERENCES fields(id) ON DELETE SET NULL');
        const before = await constraintNames();
        await runPreflight();
        expect(await constraintNames()).toEqual(before);
        expect(before).toContain('soil_lab_results_field_fkey');
    });
    it('rejects a conflicting duplicate and preserves it', async () => {
        await client.query('ALTER TABLE soil_lab_results ADD CONSTRAINT soil_lab_results_field_fkey FOREIGN KEY(field_id) REFERENCES fields(id) ON DELETE CASCADE');
        const before = await constraintNames();
        await expect(runPreflight()).rejects.toThrow('Soil field foreign keys are not equivalent');
        expect(await constraintNames()).toEqual(before);
    });
    it('rejects an incorrect canonical farmer constraint', async () => {
        await client.query('ALTER TABLE soil_lab_results DROP CONSTRAINT soil_lab_results_farmer_fkey, ADD CONSTRAINT soil_lab_results_farmer_fkey FOREIGN KEY(farmer_id) REFERENCES farmers(id) ON DELETE CASCADE');
        const before = await constraintNames();
        await expect(runPreflight()).rejects.toThrow('Unexpected soil farmer constraint');
        expect(await constraintNames()).toEqual(before);
    });
    it('rejects a missing canonical field constraint', async () => {
        await client.query('ALTER TABLE soil_lab_results DROP CONSTRAINT soil_lab_results_field_id_fkey');
        await expect(runPreflight()).rejects.toThrow();
        expect(await constraintNames()).not.toContain('soil_lab_results_field_id_fkey');
    });
});
