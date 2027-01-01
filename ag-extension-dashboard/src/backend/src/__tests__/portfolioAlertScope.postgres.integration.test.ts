import { Pool } from 'pg';
import { portfolioFarmerAlertExists } from '@/services/access/alertScope';

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const viewer = { userId: 'officer', role: 'extension_officer' };

(url ? describe : describe.skip)('portfolio farmer alert correlation on PostgreSQL', () => {
    it('excludes unrelated, foreign-tenant and expired alerts; demo views ignore broadcasts', async () => {
        const pool = new Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 5000 });
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query('CREATE TEMP TABLE farmers (id uuid, tenant_id uuid, region text) ON COMMIT DROP');
            await client.query('CREATE TEMP TABLE alerts (is_active boolean, expires_at timestamptz, tenant_id uuid, affected_farmers uuid[], location text) ON COMMIT DROP');
            const farmer = 'aaaaaaaa-0000-4000-8000-000000000001';
            const other = 'aaaaaaaa-0000-4000-8000-000000000002';
            const tenant = 'bbbbbbbb-0000-4000-8000-000000000001';
            const foreign = 'bbbbbbbb-0000-4000-8000-000000000002';
            await client.query('INSERT INTO farmers VALUES ($1,$2,$3)', [farmer, tenant, 'Central']);
            const insert = (organisation: string | null, named: string[], location: string | null, expires: string | null, active = true) =>
                client.query('INSERT INTO alerts VALUES ($1,$2,$3,$4,$5)', [active, expires, organisation, named, location]);
            const affected = async (demo = false) => (await client.query<{ affected: boolean }>(
                `SELECT ${portfolioFarmerAlertExists({ ...viewer, isDemo: demo })} AS affected FROM farmers f`,
            )).rows[0].affected;
            await insert(foreign, [], 'Central', null);
            await insert(foreign, [farmer], 'Central', null);
            await insert(tenant, [other], 'Central', null);
            await insert(tenant, [farmer], 'Central', '2000-01-01');
            await insert(tenant, [farmer], 'Central', null, false);
            await insert(null, [], 'Central', null);
            await insert(tenant, [], 'Other region', null);
            expect(await affected()).toBe(false);
            expect(await affected(true)).toBe(false);

            await insert(tenant, [], 'Central', null);
            expect(await affected()).toBe(true);
            expect(await affected(true)).toBe(false);

            await client.query('DELETE FROM alerts');
            await insert(tenant, [farmer], 'Other region', null);
            expect(await affected()).toBe(true);
            expect(await affected(true)).toBe(true);
            await client.query('ROLLBACK');
        } finally {
            client.release();
            await pool.end();
        }
    });
});
