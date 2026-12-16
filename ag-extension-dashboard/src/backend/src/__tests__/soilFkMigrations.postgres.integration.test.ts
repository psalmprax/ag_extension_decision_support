import { Client } from 'pg';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const migration = (name: string) => readFileSync(resolve(__dirname, '../../prisma/migrations', name, 'migration.sql'), 'utf8');
const legacyFarmerKeyMigration = migration('20270106090000_adopt_legacy_soil_farmer_key');
const legacyFieldKeyMigration = migration('20270106095000_adopt_legacy_soil_field_key');
const reconcileMigration = migration('20270106100000_reconcile_soil_foreign_keys');
const schema = 'soil_migrations_' + randomUUID().replace(/-/g, '');

// How the old start-up code made the table: inline REFERENCES, which Postgres names <table>_<column>_fkey.
const legacyTable = `DROP TABLE IF EXISTS soil_lab_results;
    CREATE TABLE soil_lab_results (
        id uuid PRIMARY KEY,
        farmer_id uuid REFERENCES farmers(id) ON DELETE SET NULL,
        field_id uuid REFERENCES fields(id) ON DELETE SET NULL
    )`;
// How 20260824210000 and 20260829140000 made it.
const migratedTable = `DROP TABLE IF EXISTS soil_lab_results;
    CREATE TABLE soil_lab_results (id uuid PRIMARY KEY, farmer_id uuid, field_id uuid);
    ALTER TABLE soil_lab_results ADD CONSTRAINT soil_lab_results_farmer_fkey FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE SET NULL;
    ALTER TABLE soil_lab_results ADD CONSTRAINT soil_lab_results_field_fkey FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL;
    ALTER TABLE soil_lab_results ADD CONSTRAINT soil_lab_results_field_id_fkey FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL`;
// How 20260824210000 made it where 20260829140000 was recorded as applied without running (production).
const tableWithoutFieldIdKey = `DROP TABLE IF EXISTS soil_lab_results;
    CREATE TABLE soil_lab_results (id uuid PRIMARY KEY, farmer_id uuid, field_id uuid);
    ALTER TABLE soil_lab_results ADD CONSTRAINT soil_lab_results_farmer_fkey FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE SET NULL;
    ALTER TABLE soil_lab_results ADD CONSTRAINT soil_lab_results_field_fkey FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL`;
const tableWithoutFieldKey = `DROP TABLE IF EXISTS soil_lab_results;
    CREATE TABLE soil_lab_results (id uuid PRIMARY KEY, farmer_id uuid, field_id uuid);
    ALTER TABLE soil_lab_results ADD CONSTRAINT soil_lab_results_farmer_fkey FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE SET NULL`;
const tableWithoutFarmerKey = `DROP TABLE IF EXISTS soil_lab_results;
    CREATE TABLE soil_lab_results (
        id uuid PRIMARY KEY,
        farmer_id uuid,
        field_id uuid REFERENCES fields(id) ON DELETE SET NULL
    )`;
const reconciled = [
    'soil_lab_results_farmer_fkey FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE SET NULL',
    'soil_lab_results_field_id_fkey FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL',
];

(url ? describe : describe.skip)('soil foreign key migrations on PostgreSQL', () => {
    let client: Client;
    beforeAll(async () => {
        client = new Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 15000 });
        await client.connect();
        await client.query(`CREATE SCHEMA ${schema}; SET search_path = ${schema}, pg_catalog;
            CREATE TABLE farmers(id uuid PRIMARY KEY);
            CREATE TABLE fields(id uuid PRIMARY KEY);`);
    });
    afterAll(async () => {
        if (!client) return;
        try {
            await client.query('ROLLBACK');
            await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        } finally { await client.end(); }
    });
    // The migration files hold their own BEGIN and COMMIT; a failure leaves the transaction open.
    async function apply(sql: string) {
        try {
            await client.query(sql);
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
    }
    // The three migrations, in the order Prisma runs them.
    async function applyInOrder() {
        await apply(legacyFarmerKeyMigration);
        await apply(legacyFieldKeyMigration);
        await apply(reconcileMigration);
    }
    async function foreignKeys() {
        const { rows } = await client.query<{ key: string }>(
            "SELECT conname || ' ' || pg_get_constraintdef(oid) AS key FROM pg_constraint WHERE conrelid='soil_lab_results'::regclass AND contype='f' ORDER BY conname");
        return rows.map(row => row.key);
    }

    it('renames the farmer key of a table made by the old start-up code, so the reconcile migration completes', async () => {
        await client.query(legacyTable);
        expect(await foreignKeys()).toEqual([
            'soil_lab_results_farmer_id_fkey FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE SET NULL',
            'soil_lab_results_field_id_fkey FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL',
        ]);
        const before = await foreignKeys();
        // What stage ran: the reconcile migration alone fails on this table and changes nothing.
        await expect(apply(reconcileMigration)).rejects.toThrow('query returned no rows');
        expect(await foreignKeys()).toEqual(before);

        await applyInOrder();
        expect(await foreignKeys()).toEqual(reconciled);
    });

    it('renames the field key of a table whose relationship migration never ran, so the reconcile migration completes', async () => {
        await client.query(tableWithoutFieldIdKey);
        const before = await foreignKeys();
        // What production would run: the reconcile migration alone fails on this table and changes nothing.
        await expect(apply(reconcileMigration)).rejects.toThrow('query returned no rows');
        expect(await foreignKeys()).toEqual(before);

        await applyInOrder();
        expect(await foreignKeys()).toEqual(reconciled);
    });

    it('leaves a table built by the migrations to the reconcile migration', async () => {
        await client.query(migratedTable);
        const before = await foreignKeys();
        await apply(legacyFarmerKeyMigration);
        await apply(legacyFieldKeyMigration);
        expect(await foreignKeys()).toEqual(before);
        await apply(reconcileMigration);
        expect(await foreignKeys()).toEqual(reconciled);
        // Run again, as on a database that applied the reconcile migration first (stage): nothing changes.
        await apply(legacyFarmerKeyMigration);
        await apply(legacyFieldKeyMigration);
        expect(await foreignKeys()).toEqual(reconciled);
    });

    it.each([
        'FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE',
        'FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE SET NULL ON UPDATE CASCADE',
        'FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE SET NULL DEFERRABLE',
        'FOREIGN KEY (farmer_id) REFERENCES farmers(id) MATCH FULL ON DELETE SET NULL',
        'FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE SET NULL NOT VALID',
        'FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL',
    ])('refuses a legacy farmer key the reconcile migration would refuse (%s) and changes nothing', async (definition) => {
        await client.query(tableWithoutFarmerKey);
        await client.query(`ALTER TABLE soil_lab_results ADD CONSTRAINT soil_lab_results_farmer_id_fkey ${definition}`);
        const before = await foreignKeys();
        await expect(apply(legacyFarmerKeyMigration)).rejects.toThrow('Unexpected legacy soil farmer constraint');
        expect(await foreignKeys()).toEqual(before);
    });

    it('refuses a table with no farmer key and changes nothing', async () => {
        await client.query(tableWithoutFarmerKey);
        const before = await foreignKeys();
        await expect(apply(legacyFarmerKeyMigration)).rejects.toThrow('No soil farmer constraint');
        expect(await foreignKeys()).toEqual(before);
    });

    it.each([
        'FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE CASCADE',
        'FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL ON UPDATE CASCADE',
        'FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL DEFERRABLE',
        'FOREIGN KEY (field_id) REFERENCES fields(id) MATCH FULL ON DELETE SET NULL',
        'FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL NOT VALID',
        'FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE SET NULL',
    ])('refuses a legacy field key the reconcile migration would not keep (%s) and changes nothing', async (definition) => {
        await client.query(tableWithoutFieldKey);
        await client.query(`ALTER TABLE soil_lab_results ADD CONSTRAINT soil_lab_results_field_fkey ${definition}`);
        const before = await foreignKeys();
        await expect(apply(legacyFieldKeyMigration)).rejects.toThrow('Unexpected legacy soil field constraint');
        expect(await foreignKeys()).toEqual(before);
    });

    it('refuses a table with no field key and changes nothing', async () => {
        await client.query(tableWithoutFieldKey);
        const before = await foreignKeys();
        await expect(apply(legacyFieldKeyMigration)).rejects.toThrow('No soil field constraint');
        expect(await foreignKeys()).toEqual(before);
    });
});
