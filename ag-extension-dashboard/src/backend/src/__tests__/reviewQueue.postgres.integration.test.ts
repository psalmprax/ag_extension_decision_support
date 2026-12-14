import { Client, Pool } from 'pg';
import { getPool } from '@/services/db/pool';
import { query } from '@/services/db/query';
import { enqueueAdvisoryReview } from '@/services/knowledge/reviewQueue';

jest.mock('@/services/db/pool', () => ({ getPool: jest.fn() }));
jest.mock('@/services/databaseService', () => ({ query: jest.requireActual('@/services/db/query').query }));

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
            CREATE TABLE farmers (id text PRIMARY KEY, tenant_id text, is_active boolean);
            CREATE TABLE chat_conversations (id text PRIMARY KEY, farmer_id text, kind text);
            CREATE TABLE recommendation_reviews (
                id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id text, farmer_id text,
                created_by text, recommendation text, evidence_status text, trigger text
            );
            INSERT INTO farmers VALUES ('farmer','tenant',true);
            INSERT INTO chat_conversations VALUES ('conversation','farmer','farmer_thread');
        `);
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

    it('does not insert review evidence for an inactive farmer', async () => {
        await pool.query("UPDATE farmers SET is_active=false WHERE id='farmer'");
        await expect(enqueueAdvisoryReview(input)).resolves.toBeNull();
    });
});
