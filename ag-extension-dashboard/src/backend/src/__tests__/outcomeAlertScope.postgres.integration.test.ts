import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { query } from '@/services/databaseService';
import { alertScopeSql } from '@/services/access/alertScope';
import { adviceEfficacyService, type OutcomeInput } from '@/services/adviceEfficacyService';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;

(url ? describe : describe.skip)('outcome and named-alert scope on PostgreSQL', () => {
    it('does not disclose foreign alerts or outcomes, and refuses mismatched visit/photo bindings', async () => {
        const pool = new Pool({ connectionString: url, max: 1 });
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`
                CREATE TEMP TABLE users(id uuid, tenant_id uuid, region text, is_active boolean, is_demo boolean);
                CREATE TEMP TABLE farmers(id uuid, tenant_id uuid, region text, is_demo boolean, user_id uuid, assigned_officer_id uuid);
                CREATE TEMP TABLE alerts(id uuid, tenant_id uuid, affected_farmers uuid[]);
                CREATE TEMP TABLE visits(id uuid, farmer_id uuid);
                CREATE TEMP TABLE upload_records(id uuid, farmer_id uuid, tenant_id uuid, status text, deleted_at timestamptz, scan_status text, mime_type text);
                CREATE TEMP TABLE recommendation_outcomes(id uuid DEFAULT gen_random_uuid(), visit_id uuid, farmer_id uuid, officer_id uuid,
                  crop text, advice_category text, advice_summary text, outcome text, follow_up_photo_id uuid, officer_notes text, measured_at timestamptz DEFAULT now());
            `);
            jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => client.query(sql, params)) as typeof query);
            const officer = randomUUID(), manager = randomUUID(), tenant = randomUUID(), foreignTenant = randomUUID();
            const farmer = randomUUID(), foreign = randomUUID(), visit = randomUUID(), photo = randomUUID();
            await client.query("INSERT INTO users VALUES ($1,$2,'Central',true,false),($3,$2,'Central',true,false)", [officer, tenant, manager]);
            await client.query("INSERT INTO farmers VALUES ($1,$2,'Central',false,NULL,$3),($4,$5,'Central',false,NULL,$3)", [farmer, tenant, officer, foreign, foreignTenant]);
            await client.query('INSERT INTO visits VALUES ($1,$2)', [visit, farmer]);
            await client.query("INSERT INTO upload_records VALUES ($1,$2,$3,'active',NULL,'clean','image/jpeg')", [photo, foreign, foreignTenant]);
            const wrong = randomUUID(), right = randomUUID();
            await client.query('INSERT INTO alerts VALUES ($1,$2,ARRAY[$3::uuid]),($4,$5,ARRAY[$3::uuid,$6::uuid])',
                [wrong, foreignTenant, farmer, right, tenant, foreign]);
            const principal = { userId: officer, role: 'extension_officer' };
            const scope = (await alertScopeSql(principal))!;
            const visible = await client.query(`SELECT id, ${scope.farmers} AS farmers FROM alerts WHERE true ${scope.clause}`, scope.params);
            expect(visible.rows).toEqual([{ id: right, farmers: [farmer] }]);
            const input: OutcomeInput = { farmerId: farmer, visitId: visit, officerId: officer, crop: 'maize',
                adviceCategory: 'pest', adviceSummary: 'Observe leaves', outcome: 'improved' };
            expect(await adviceEfficacyService.recordOutcome({ ...input, farmerId: foreign }, principal)).toBeNull();
            expect(await adviceEfficacyService.recordOutcome({ ...input, followUpPhotoId: photo }, principal)).toBeNull();
            expect(await adviceEfficacyService.recordOutcome(input, principal)).toMatchObject({ farmerId: farmer });
            await client.query("INSERT INTO recommendation_outcomes(farmer_id,officer_id,crop,advice_category,outcome) VALUES ($1,$2,'maize','pest','worsened')", [foreign, officer]);
            const summary = await adviceEfficacyService.getEfficacySummary({ principal: { userId: manager, role: 'regional_manager' } });
            expect(summary).toMatchObject({ totalOutcomes: 1, successCount: 1, causalEffectEstablished: false });
            await client.query('ROLLBACK');
        } finally {
            client.release();
            await pool.end();
        }
    });
});
