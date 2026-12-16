import { Client, Pool } from 'pg';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getPool } from '@/services/db/pool';
import { query } from '@/services/db/query';
import { enqueueAdvisoryReview, enqueueKnowledgeReview, persistKnowledgeReview } from '@/services/knowledge/reviewQueue';
import { query as reviewQuery } from '@/services/databaseService';

jest.mock('@/services/db/pool', () => ({ getPool: jest.fn() }));
jest.mock('@/services/databaseService', () => ({ query: jest.fn(jest.requireActual('@/services/db/query').query) }));

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const schema = `review_deadline_test_${process.pid}`;

(url ? describe : describe.skip)('review write deadline on PostgreSQL', () => {
    let admin: Client;
    let pool: Pool;
    beforeAll(async () => {
        admin = new Client({ connectionString: url });
        await admin.connect();
        await admin.query(`CREATE SCHEMA ${schema}`);
        pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 3 });
        jest.mocked(getPool).mockReturnValue(pool);
        await pool.query(`
            CREATE TABLE farmers (id text PRIMARY KEY, tenant_id text, is_active boolean,
                is_demo boolean DEFAULT false, user_id text, assigned_officer_id text, region text, created_at timestamp DEFAULT NOW());
            CREATE TABLE users (id text PRIMARY KEY, tenant_id text, role text, is_active boolean,
                is_demo boolean DEFAULT false, is_system_admin boolean DEFAULT false, region text);
            CREATE TABLE knowledge_request_identities (created_by text NOT NULL REFERENCES users(id) ON DELETE CASCADE,request_key_hash varchar(64) NOT NULL,created_at timestamp DEFAULT NOW(),PRIMARY KEY(created_by,request_key_hash));
            CREATE TABLE knowledge_searches (id uuid PRIMARY KEY,user_id text NOT NULL,query text NOT NULL,answer text,reasoning text,visuals jsonb,category text,created_at timestamp DEFAULT NOW());
            CREATE TABLE chat_conversations (id text PRIMARY KEY, farmer_id text, kind text);
            CREATE TABLE recommendation_reviews (
                id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id text, farmer_id text,
                created_by text, recommendation text, evidence_status text, trigger text, review_provenance jsonb
            );
            INSERT INTO farmers (id,tenant_id,is_active,user_id) VALUES ('farmer','tenant',true,'farmer-user');
            INSERT INTO users (id,tenant_id,role,is_active) VALUES ('farmer-user','tenant','farmer',true);
            INSERT INTO chat_conversations VALUES ('conversation','farmer','farmer_thread');
        `);
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20270104100000_knowledge_operation_scope/migration.sql'),'utf8'));
    });
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) {
            await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
            await admin.end();
        }
    });
    const input = { conversationId: 'conversation', createdBy: 'farmer-user', recommendation: 'staff evidence', trigger: 'no_sources' as const };

    it('cancels lock-blocked review inserts and returns their connections without leaking the timeout', async () => {
        await admin.query('BEGIN');
        try {
            await admin.query(`LOCK TABLE ${schema}.recommendation_reviews IN ACCESS EXCLUSIVE MODE`);
            const first = enqueueAdvisoryReview(input);
            const second = enqueueAdvisoryReview(input);
            const independent = await query<{ value: number }>('SELECT 1 AS value');
            expect(independent.rows[0]?.value).toBe(1);
            await expect(Promise.all([first, second])).resolves.toEqual([null, null]);
            expect(pool.waitingCount).toBe(0);
        } finally {
            await admin.query('ROLLBACK');
        }
        expect((await query<{ value: string }>("SELECT current_setting('statement_timeout') AS value")).rows[0]?.value).toBe('0');
        await expect(enqueueAdvisoryReview(input)).resolves.toEqual(expect.any(String));
    }, 15_000);

    it('executes the actual atomic SQL successfully for a currently authorized farmer', async () => {
        let databaseFailure: unknown;
        jest.mocked(reviewQuery).mockImplementationOnce(async (sql, params, options) => {
            try { return await query(sql, params, options); }
            catch (error) { databaseFailure = error; throw error; }
        });
        const result = await persistKnowledgeReview({userId:'farmer-user',expectedTenantId:'tenant',question:'sql positive control',recommendation:'synthetic private evidence',trigger:'no_sources',history:{answer:'Safe positive control'}});
        // Synthetic fixture only: surface the original database error in CI rather than hiding it behind a null result.
        if (databaseFailure) throw databaseFailure;
        expect(result).toMatchObject({reviewStatus:'pending'});
        expect((await pool.query('SELECT h.answer FROM knowledge_searches h JOIN recommendation_reviews r ON r.id=h.id WHERE h.id=$1',[result?.id])).rows).toEqual([{answer:'Safe positive control'}]);
    });

    it('reconciles an acknowledged-lost PostgreSQL commit without a second insert', async () => {
        jest.mocked(reviewQuery).mockImplementationOnce(async (sql, params, options) => {
            await query(sql, params, options);
            throw new Error('simulated lost COMMIT acknowledgement');
        });
        const id = await enqueueKnowledgeReview({ userId: 'farmer-user', expectedTenantId: 'tenant', history: { answer: 'Safe guidance' }, question: 'q', recommendation: 'ambiguous private candidate', trigger: 'no_sources' });
        expect(id).toEqual(expect.any(String));
        const rows = await pool.query("SELECT id FROM recommendation_reviews WHERE recommendation LIKE '%ambiguous private candidate'");
        expect(rows.rows).toEqual([{ id }]);
        expect((await pool.query('SELECT id,answer FROM knowledge_searches WHERE id=$1',[id])).rows).toEqual([{id,answer:'Safe guidance'}]);
    });

    it('rolls back both records when safe history cannot be inserted', async () => {
        await pool.query("ALTER TABLE knowledge_searches ADD CONSTRAINT fixture_history_refusal CHECK (answer <> 'Refused history') NOT VALID");
        try {
            await expect(enqueueKnowledgeReview({ userId:'farmer-user',expectedTenantId:'tenant',question:'rollback question',recommendation:'rollback private candidate',trigger:'no_sources',history:{answer:'Refused history'} })).resolves.toBeNull();
            expect((await pool.query("SELECT COUNT(*)::int AS n FROM recommendation_reviews WHERE recommendation LIKE '%rollback private candidate'")).rows[0].n).toBe(0);
            expect((await pool.query("SELECT COUNT(*)::int AS n FROM knowledge_searches WHERE query='rollback question'")).rows[0].n).toBe(0);
        } finally { await pool.query('ALTER TABLE knowledge_searches DROP CONSTRAINT fixture_history_refusal'); }
    });

    it('rolls back safe history when the private review insert fails', async () => {
        await pool.query("ALTER TABLE recommendation_reviews ADD CONSTRAINT fixture_review_refusal CHECK (recommendation NOT LIKE '%refused candidate') NOT VALID");
        try {
            await expect(enqueueKnowledgeReview({ userId:'farmer-user',expectedTenantId:'tenant',question:'review rollback question',recommendation:'refused candidate',trigger:'no_sources',history:{answer:'Safe guidance'} })).resolves.toBeNull();
            expect((await pool.query("SELECT COUNT(*)::int AS n FROM knowledge_searches WHERE query='review rollback question'")).rows[0].n).toBe(0);
        } finally { await pool.query('ALTER TABLE recommendation_reviews DROP CONSTRAINT fixture_review_refusal'); }
    });

    it('rejects review persistence after a transfer since retrieval', async () => {
        await pool.query("UPDATE farmers SET tenant_id='new-tenant' WHERE id='farmer'");
        await pool.query("UPDATE users SET tenant_id='new-tenant' WHERE id='farmer-user'");
        try {
            await expect(enqueueKnowledgeReview({ userId: 'farmer-user', expectedTenantId: 'tenant', history: { answer: 'Safe guidance' }, question: 'q', recommendation: 'stale tenant candidate', trigger: 'no_sources' })).resolves.toBeNull();
            const count = await pool.query("SELECT COUNT(*)::int AS n FROM recommendation_reviews WHERE recommendation LIKE '%stale tenant candidate'");
            expect(count.rows[0]?.n).toBe(0);
        } finally {
            await pool.query("UPDATE farmers SET tenant_id='tenant' WHERE id='farmer'");
            await pool.query("UPDATE users SET tenant_id='tenant' WHERE id='farmer-user'");
        }
    });

    it('does not confirm a formerly committed review after a tenant transfer', async () => {
        jest.mocked(reviewQuery).mockImplementationOnce(async (sql, params, options) => {
            await query(sql, params, options);
            await pool.query("UPDATE farmers SET tenant_id='new-tenant' WHERE id='farmer'");
            throw new Error('simulated lost COMMIT acknowledgement after transfer');
        });
        try {
            await expect(enqueueKnowledgeReview({ userId: 'farmer-user', expectedTenantId: 'tenant', history: { answer: 'Safe guidance' }, question: 'q', recommendation: 'transfer candidate', trigger: 'no_sources' })).resolves.toBeNull();
        } finally {
            await pool.query("UPDATE farmers SET tenant_id='tenant' WHERE id='farmer'");
        }
    });

    it('does not resurrect a committed review erased before confirmation', async () => {
        jest.mocked(reviewQuery).mockImplementationOnce(async (sql, params, options) => {
            await query(sql, params, options);
            await pool.query('DELETE FROM recommendation_reviews WHERE id=$1', [params?.[4]]);
            throw new Error('simulated lost COMMIT acknowledgement after erasure');
        });
        await expect(enqueueKnowledgeReview({ userId: 'farmer-user', expectedTenantId: 'tenant', history: { answer: 'Safe guidance' }, question: 'q', recommendation: 'erased candidate', trigger: 'no_sources' })).resolves.toBeNull();
        const count = await pool.query("SELECT COUNT(*)::int AS n FROM recommendation_reviews WHERE recommendation LIKE '%erased candidate'");
        expect(count.rows[0]?.n).toBe(0);
    });

    it('records history but no private review for an authorized staff account', async () => {
        await pool.query("INSERT INTO users (id,tenant_id,role,is_active) VALUES ('staff-user','tenant','extension_officer',true)");
        const result = await persistKnowledgeReview({userId:'staff-user',expectedTenantId:'tenant',question:'staff question',recommendation:'not for review',trigger:'no_sources',history:{answer:'Staff guidance'}});
        expect(result).toMatchObject({reviewStatus:'not_required'});
        expect((await pool.query("SELECT answer FROM knowledge_searches WHERE user_id='staff-user'")).rows).toEqual([{answer:'Staff guidance'}]);
        expect((await pool.query("SELECT COUNT(*)::int AS n FROM recommendation_reviews WHERE created_by='staff-user'")).rows[0].n).toBe(0);
    });

    it.each(['farmer-user','staff-user'])('reconciles a lost history-only acknowledgement for %s without duplicate writes', async userId => {
        jest.mocked(reviewQuery).mockImplementationOnce(async (sql, params, options) => {
            await query(sql, params, options);
            throw new Error('simulated lost history-only COMMIT acknowledgement');
        });
        const result=await persistKnowledgeReview({userId,expectedTenantId:'tenant',question:'history-only acknowledgement',recommendation:'safe candidate',trigger:userId==='farmer-user'?null:'no_sources',requestKeyHash:'c'.repeat(64),history:{answer:'Safe history-only guidance'}});
        expect(result).toMatchObject({reviewStatus:'not_required',id:expect.any(String)});
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM knowledge_searches WHERE user_id=$1 AND query=$2',[userId,'history-only acknowledgement'])).rows[0].n).toBe(1);
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM recommendation_reviews WHERE id=$1',[result?.id])).rows[0].n).toBe(0);
    });

    it('does not confirm a history-only write after account role changes', async () => {
        jest.mocked(reviewQuery).mockImplementationOnce(async (sql, params, options) => {
            await query(sql, params, options);
            await pool.query("UPDATE users SET role='admin' WHERE id='staff-user'");
            throw new Error('simulated role change after commit');
        });
        try {
            await expect(persistKnowledgeReview({userId:'staff-user',expectedTenantId:'tenant',question:'old role',recommendation:'private candidate',trigger:null,history:{answer:'Safe history'}})).resolves.toBeNull();
        } finally { await pool.query("UPDATE users SET role='extension_officer' WHERE id='staff-user'"); }
    });

    it('does not confirm a review-required write as history-only after erasure and role change', async () => {
        jest.mocked(reviewQuery).mockImplementationOnce(async (sql, params, options) => {
            await query(sql, params, options);
            await pool.query('DELETE FROM recommendation_reviews WHERE id=$1',[params?.[4]]);
            await pool.query("UPDATE users SET role='extension_officer' WHERE id='farmer-user'");
            throw new Error('simulated erased review and role change');
        });
        try {
            await expect(persistKnowledgeReview({userId:'farmer-user',expectedTenantId:'tenant',question:'erased required review',recommendation:'private candidate',trigger:'no_sources',history:{answer:'Safe history'}})).resolves.toBeNull();
        } finally { await pool.query("UPDATE users SET role='farmer' WHERE id='farmer-user'"); }
    });

    it('does not confirm a history-only operation after its originating farmer profile is replaced', async () => {
        jest.mocked(reviewQuery).mockImplementationOnce(async (sql, params, options) => {
            await query(sql, params, options);
            await pool.query("UPDATE farmers SET is_active=false WHERE id='farmer'");
            await pool.query("INSERT INTO farmers (id,tenant_id,is_active,user_id) VALUES ('replacement','tenant',true,'farmer-user')");
            throw new Error('simulated farmer replacement after commit');
        });
        try {
            await expect(persistKnowledgeReview({userId:'farmer-user',expectedTenantId:'tenant',question:'replaced farmer',recommendation:'safe candidate',trigger:null,history:{answer:'Safe history'}})).resolves.toBeNull();
        } finally {
            await pool.query("DELETE FROM farmers WHERE id='replacement'");
            await pool.query("UPDATE farmers SET is_active=true WHERE id='farmer'");
        }
    });

    it('admits only one concurrent keyed operation, including a changed candidate or trigger', async () => {
        const input = {userId:'farmer-user',expectedTenantId:'tenant',requestKeyHash:'a'.repeat(64),question:'keyed question',recommendation:'private keyed candidate',trigger:'no_sources' as const,history:{answer:'Safe keyed history'}};
        const results=await Promise.all([persistKnowledgeReview(input),persistKnowledgeReview({...input,trigger:null,recommendation:'different'})]);
        expect(results.filter(x=>x?.reviewStatus==='conflict')).toHaveLength(1);
        expect(results.filter(x=>x?.id)).toHaveLength(1);
        expect((await pool.query("SELECT COUNT(*)::int AS n FROM knowledge_searches WHERE query='keyed question'")).rows[0].n).toBe(1);
        expect((await pool.query("SELECT COUNT(*)::int AS n FROM knowledge_request_identities WHERE request_key_hash=$1",[input.requestKeyHash])).rows[0].n).toBe(1);
        await pool.query("DELETE FROM knowledge_searches WHERE query='keyed question'");
        await expect(persistKnowledgeReview(input)).resolves.toEqual({id:null,reviewStatus:'conflict'});
    });

    it('does not consume a key on a rolled-back history insert', async () => {
        const input={userId:'farmer-user',expectedTenantId:'tenant',requestKeyHash:'b'.repeat(64),question:'retry rollback',recommendation:'private retry',trigger:'no_sources' as const,history:{answer:'Fail keyed history'}};
        await pool.query("ALTER TABLE knowledge_searches ADD CONSTRAINT fixture_key_refusal CHECK (answer <> 'Fail keyed history') NOT VALID");
        try {
            await expect(persistKnowledgeReview(input)).resolves.toBeNull();
            expect((await pool.query("SELECT COUNT(*)::int AS n FROM knowledge_request_identities WHERE request_key_hash=$1",[input.requestKeyHash])).rows[0].n).toBe(0);
        } finally { await pool.query('ALTER TABLE knowledge_searches DROP CONSTRAINT fixture_key_refusal'); }
        await expect(persistKnowledgeReview({...input,history:{answer:'Safe retry'}})).resolves.toMatchObject({reviewStatus:'pending'});
    });

    it('rejects a replaced or ambiguous retrieval profile before the initial write', async () => {
        const input = {userId:'farmer-user',expectedTenantId:'tenant',question:'stale retrieval profile',recommendation:'private evidence',trigger:'no_sources' as const,history:{answer:'Safe guidance'}};
        await pool.query("UPDATE farmers SET is_active=false WHERE id='farmer'");
        await pool.query("INSERT INTO farmers (id,tenant_id,is_active,user_id) VALUES ('replacement-before-write','tenant',true,'farmer-user')");
        try {
            await expect(persistKnowledgeReview({...input,expectedScope:{tenantId:'tenant',role:'farmer',farmerId:'farmer'}})).resolves.toBeNull();
            await expect(persistKnowledgeReview({...input,expectedScope:{tenantId:'tenant',role:'farmer',farmerId:null}})).resolves.toBeNull();
            await expect(persistKnowledgeReview({...input,expectedScope:null})).resolves.toBeNull();
            expect((await pool.query("SELECT COUNT(*)::int AS n FROM knowledge_searches WHERE query='stale retrieval profile'")).rows[0].n).toBe(0);
            await expect(persistKnowledgeReview({...input,expectedScope:{tenantId:'tenant',role:'farmer',farmerId:'replacement-before-write'}})).resolves.toMatchObject({reviewStatus:'pending'});
        } finally {
            await pool.query("DELETE FROM farmers WHERE id='replacement-before-write'");
            await pool.query("UPDATE farmers SET is_active=true WHERE id='farmer'");
        }
    });

    it('rejects a role change between retrieval and the initial write', async () => {
        const input={userId:'staff-user',expectedTenantId:'tenant',expectedScope:{tenantId:'tenant',role:'extension_officer',farmerId:null},question:'old retrieval role',recommendation:'private evidence',trigger:null,history:{answer:'Safe guidance'}};
        await pool.query("UPDATE users SET role='admin' WHERE id='staff-user'");
        try {
            await expect(persistKnowledgeReview(input)).resolves.toBeNull();
            expect((await pool.query("SELECT COUNT(*)::int AS n FROM knowledge_searches WHERE query='old retrieval role'")).rows[0].n).toBe(0);
        } finally { await pool.query("UPDATE users SET role='extension_officer' WHERE id='staff-user'"); }
    });

    it('does not insert review evidence for an inactive farmer', async () => {
        await pool.query("UPDATE farmers SET is_active=false WHERE id='farmer'");
        await expect(enqueueAdvisoryReview(input)).resolves.toBeNull();
    });
});
