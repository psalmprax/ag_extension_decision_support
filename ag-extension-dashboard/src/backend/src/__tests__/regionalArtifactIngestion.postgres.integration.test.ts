import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client, Pool, type PoolClient } from 'pg';
import { query, withTransaction } from '@/services/databaseService';
import { ingestRegionalArtifact, regionalArtifactSchema, preflightRegionalRetrieval } from '@/services/data/regionalArtifactIngestion';

jest.mock('@/services/databaseService', () => ({ query: jest.fn(), withTransaction: jest.fn() }));

const adminId = '11111111-1111-4111-8111-111111111111';
const tenantAdminId = '22222222-2222-4222-8222-222222222222';
const artifact = {
    sourceId: 'nasa-power', productVersion: 'fixture-exact-release',
    sourceReference: 'https://power.larc.nasa.gov/docs/',
    upstreamArtifactHash: 'a'.repeat(64), gridLatitude: -13.25, gridLongitude: 34.0,
    observations: [{ observedOn: '2025-01-01', temperatureC: 25 }, { observedOn: '2025-01-02', precipitationMm: 12 }],
};

describe('bounded public regional artifact input', () => {
    it('accepts a declared source artifact with bounded typed observations', () => {
        expect(regionalArtifactSchema.safeParse(artifact).success).toBe(true);
    });
    it('rejects physically inconsistent complete soil texture without fabricating a normalized composition', () => {
        const soil = { ...artifact, sourceId: 'soilgrids', sourceReference: 'https://isric.org/',
            observations: [{ depth: '0-5cm', sandPct: 60, siltPct: 60, clayPct: 20 }] };
        expect(regionalArtifactSchema.safeParse(soil).success).toBe(false);
        expect(regionalArtifactSchema.safeParse({ ...soil, observations: [{ depth: '0-5cm', sandPct: 50, siltPct: 30, clayPct: 20 }] }).success).toBe(true);
    });
    it.each([
        { ...artifact, gridLatitude: -13.123456 },
        { ...artifact, sourceReference: 'https://power.larc.nasa.gov/?token=private' },
        { ...artifact, sourceReference: 'https://example.com/nasa' },
        { ...artifact, observations: [{ observedOn: '2025-02-30', temperatureC: 25 }] },
        { ...artifact, observations: [{ observedOn: '2025-01-01', farmerId: 'personal', temperatureC: 25 }] },
        { ...artifact, observations: [artifact.observations[0], artifact.observations[0]] },
    ])('refuses invalid dates, personal fields, precision and untrusted references', value => {
        expect(regionalArtifactSchema.safeParse(value).success).toBe(false);
    });
});

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const schema = `ag_artifact_test_${process.pid}`;
(url ? describe : describe.skip)('governed agricultural artifacts on PostgreSQL', () => {
    let admin: Client;
    let pool: Pool;
    beforeAll(async () => {
        admin = new Client({ connectionString: url });
        await admin.connect();
        await admin.query(`CREATE SCHEMA ${schema}`);
        pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 3 });
        await pool.query(`
            CREATE TABLE users (id uuid PRIMARY KEY, role text, is_system_admin boolean, is_active boolean, is_demo boolean);
            CREATE FUNCTION prevent_decision_event_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'fixture append-only'; END; $$;
        `);
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261212120000_data_source_policy_registry/migration.sql'), 'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261225100000_governed_agricultural_artifacts/migration.sql'), 'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261228100000_provider_artifact_retrieval/migration.sql'), 'utf8'));
        await pool.query("INSERT INTO users VALUES ($1,'admin',true,true,false),($2,'admin',false,true,false)", [adminId, tenantAdminId]);
        await pool.query(`INSERT INTO data_source_policies(source_id,source_name,product_version,licence,licence_url,source_url,
            publisher_permission_reference,rights_verified,permitted_uses,attribution,review_notes,reviewed_by)
            VALUES ('nasa-power','Fixture NASA','fixture-exact-release','fixture','https://power.larc.nasa.gov/','https://power.larc.nasa.gov/',
                'https://power.larc.nasa.gov/docs/',true,'["commercial_service","persistent_storage"]','fixture attribution','fixture verified review for testing only',$1),
            ('soilgrids','Fixture soil','fixture-exact-release','fixture','https://isric.org/','https://isric.org/',
                'https://isric.org/',true,'["commercial_service"]','fixture attribution','fixture verified review for testing only',$1)`, [adminId]);
        jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
            const result = await pool.query(sql, params);
            return { rows: result.rows, rowCount: result.rowCount ?? 0 };
        }) as typeof query);
        jest.mocked(withTransaction).mockImplementation(async <T>(run: (client: PoolClient) => Promise<T>): Promise<T> => {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const result = await run(client);
                await client.query('COMMIT');
                return result;
            } catch (error) {
                await client.query('ROLLBACK');
                throw error;
            } finally { client.release(); }
        });
    });
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });
    it('denies non-system administrators, mismatched versions and absent storage rights', async () => {
        await expect(ingestRegionalArtifact(tenantAdminId, artifact)).rejects.toMatchObject({ status: 403 });
        await expect(ingestRegionalArtifact(adminId, { ...artifact, productVersion: 'other' })).rejects.toMatchObject({ status: 409 });
        await expect(ingestRegionalArtifact(adminId, {
            ...artifact, sourceId: 'soilgrids', sourceReference: 'https://isric.org/',
            observations: [{ depth: '0-5cm', ph: 6 }],
        })).rejects.toMatchObject({ status: 409 });
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM data_ingestion_runs')).rows[0].n).toBe(0);
    });
    it('rejects stale preflight policy identity and distinguishes retrieval provenance from operator claims',async()=>{
        const policyId=await preflightRegionalRetrieval(adminId,'nasa-power',artifact.productVersion);
        const retrieved={...artifact,upstreamArtifactHash:'c'.repeat(64),observations:[{observedOn:'2024-12-01',temperatureC:20}]};
        const evidence={policyId,requestMetadata:{gridLatitude:-13,gridLongitude:34},retrievedAt:'2025-01-03T00:00:00Z'};
        await expect(ingestRegionalArtifact(adminId,retrieved,{...evidence,policyId:tenantAdminId})).rejects.toMatchObject({status:409});
        const first=await ingestRegionalArtifact(adminId,retrieved,evidence);
        expect(first.recordsStored).toBe(1);
        const row=await pool.query('SELECT retrieval_kind,request_metadata,retrieved_at FROM data_ingestion_runs WHERE id=$1',[first.runId]);
        expect(row.rows[0]).toMatchObject({retrieval_kind:'provider_retrieved_version_declared',request_metadata:evidence.requestMetadata});
        expect(row.rows[0].retrieved_at).not.toBeNull();
        const declared=await ingestRegionalArtifact(adminId,retrieved);
        expect(declared.runId).not.toBe(first.runId);
        expect(declared.recordsStored).toBe(0);
        const manual=await pool.query('SELECT retrieval_kind,retrieved_at FROM data_ingestion_runs WHERE id=$1',[declared.runId]);
        expect(manual.rows[0]).toEqual({retrieval_kind:'operator_submitted_not_provider_verified',retrieved_at:null});
    });

    it('deduplicates reordered submissions, preserves changed content as a new record and denies revoked rights', async () => {
        const first = await ingestRegionalArtifact(adminId, artifact);
        expect(first).toMatchObject({ recordsReceived: 2, recordsStored: 2, replayed: false });
        const replay = await ingestRegionalArtifact(adminId, { ...artifact, observations: [...artifact.observations].reverse() });
        expect(replay).toEqual({ ...first, replayed: true });
        const revised = await ingestRegionalArtifact(adminId, {
            ...artifact, upstreamArtifactHash: 'b'.repeat(64),
            observations: [{ observedOn: '2025-01-01', temperatureC: 26 }, artifact.observations[1]],
        });
        expect(revised).toMatchObject({ recordsReceived: 2, recordsStored: 1, replayed: false });
        const rows = await pool.query("SELECT payload,license_snapshot FROM agricultural_data_records WHERE observed_on='2025-01-01' ORDER BY payload->>'temperatureC'");
        expect(rows.rows.map(row => row.payload.temperatureC)).toEqual([25, 26]);
        expect(rows.rows[0].license_snapshot).toMatchObject({ productVersion: 'fixture-exact-release', groundingAllowed: false, trainingAllowed: false });
        await expect(pool.query("UPDATE agricultural_data_records SET payload='{}'")).rejects.toMatchObject({ code: '55000' });
        await pool.query("UPDATE data_source_policies SET status='revoked' WHERE source_id='nasa-power'");
        await expect(ingestRegionalArtifact(adminId, artifact)).rejects.toMatchObject({ status: 409 });
    });
});
