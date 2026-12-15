import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { query } from '@/services/databaseService';
import { findSharedAnswer, knowledgeSourcesRevision, saveSharedAnswer } from '@/services/knowledge/sharedAnswerCache';
import type { FinalAnswer } from '@/services/knowledge/types';
import { pruneExpiredSharedAnswers } from '@/workers/sharedAnswerRetentionWorker';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn() } }));

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const mockQuery = jest.mocked(query);
const article = randomUUID();
const missing = randomUUID();
const key = randomBytes(32).toString('hex');
const longAnswer = 'Synthetic cache fixture. '.repeat(12);

function response(id = article): FinalAnswer {
    return {
        answer: longAnswer, reasoning: 'Synthetic fixture', answerMode: 'generated', cached: false,
        contextUsed: [{ id, content: 'Synthetic source', metadata: { title: 'Synthetic' }, score: 1 }],
    };
}

(url ? describe : describe.skip)('shared answer cache on migrated PostgreSQL', () => {
    let client: Client;
    let writer: Client;
    beforeAll(async () => {
        client = new Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 4000 });
        writer = new Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 4000 });
        await client.connect();
        await writer.connect();
        mockQuery.mockImplementation(async (sql, params) => {
            const result = await client.query(sql, params);
            return { rows: result.rows, rowCount: result.rowCount ?? 0 } as never;
        });
        await client.query(
            'INSERT INTO knowledge_articles (id,title,content,tags,crops,regions) VALUES ($1,$2,$3,ARRAY[]::text[],ARRAY[]::text[],ARRAY[]::text[])',
            [article, 'Synthetic cache fixture', 'Original content'],
        );
    });
    beforeEach(async () => {
        await client.query('DELETE FROM shared_answer_cache WHERE scope_key=$1', [key]);
        await client.query('UPDATE knowledge_articles SET content=$2 WHERE id=$1', [article, 'Original content']);
    });
    afterAll(async () => {
        if (writer) await writer.end();
        if (client) {
            try {
                await client.query('DELETE FROM shared_answer_cache WHERE scope_key=$1', [key]);
                await client.query('DELETE FROM knowledge_articles WHERE id=$1', [article]);
            } finally { await client.end(); }
        }
    });
    async function seed() {
        const revision = await knowledgeSourcesRevision(response().contextUsed);
        expect(revision).not.toBeNull();
        if (!revision) throw new Error('Missing fixture revision');
        await saveSharedAnswer(key, response(), 7, revision);
        expect((await client.query('SELECT scope_key FROM shared_answer_cache WHERE scope_key=$1', [key])).rowCount).toBe(1);
        return revision;
    }
    async function hits() {
        return (await client.query<{hit_count:number}>('SELECT hit_count FROM shared_answer_cache WHERE scope_key=$1', [key])).rows[0]?.hit_count;
    }

    it('returns a valid answer and counts only successful SQL admission', async () => {
        await seed();
        expect(await findSharedAnswer(key)).toMatchObject({ answer: longAnswer, cached: true });
        expect(await hits()).toBe(1);
        await client.query('UPDATE knowledge_articles SET content=$2 WHERE id=$1', [article, 'Edited content']);
        await expect(findSharedAnswer(key)).resolves.toBeNull();
        expect(await hits()).toBe(1);
    });

    it('does not certify or store missing articles even with a matching empty fingerprint', async () => {
        await expect(knowledgeSourcesRevision(response(missing).contextUsed)).resolves.toBeNull();
        const raw = await client.query<{fingerprint:string}>('SELECT knowledge_sources_fingerprint($1::uuid[]) AS fingerprint', [[missing]]);
        await saveSharedAnswer(key, response(missing), 7, { articleIds: [missing], fingerprint: raw.rows[0]!.fingerprint, publicationOrder: '1' });
        expect(await hits()).toBeUndefined();
        await client.query(
            'INSERT INTO shared_answer_cache(scope_key,answer,source_ids,sources_fingerprint,expires_at) VALUES($1,$2::jsonb,$3,$4,NOW()+interval \'1 hour\')',
            [key, JSON.stringify(response(missing)), [missing], raw.rows[0]!.fingerprint],
        );
        await expect(findSharedAnswer(key)).resolves.toBeNull();
        expect(await hits()).toBe(0);
    });

    it('rejects review-bound and expired rows without incrementing hits', async () => {
        await seed();
        await client.query('UPDATE shared_answer_cache SET answer=answer || $2::jsonb WHERE scope_key=$1', [key, JSON.stringify({ reviewStatus: 'pending' })]);
        await expect(findSharedAnswer(key)).resolves.toBeNull();
        expect(await hits()).toBe(0);
        await client.query("UPDATE shared_answer_cache SET answer=answer - 'reviewStatus', expires_at=NOW()-interval '1 second' WHERE scope_key=$1", [key]);
        await expect(findSharedAnswer(key)).resolves.toBeNull();
        expect(await hits()).toBe(0);
    });

    it('prunes expired rows without advisory writes and preserves a live row', async () => {
        await seed();
        const expiredKey = randomBytes(32).toString('hex');
        await client.query('BEGIN');
        try {
            await client.query("UPDATE shared_answer_retention_state SET next_run_at=TIMESTAMPTZ '1970-01-01 00:00:00+00' WHERE id=1");
            await client.query(`INSERT INTO shared_answer_cache(scope_key,answer,source_ids,sources_fingerprint,expires_at)
                SELECT $2,answer,source_ids,sources_fingerprint,TIMESTAMP '1900-01-01' FROM shared_answer_cache WHERE scope_key=$1`, [key, expiredKey]);
            expect(await pruneExpiredSharedAnswers()).toBeGreaterThanOrEqual(1);
            expect((await client.query('SELECT scope_key FROM shared_answer_cache WHERE scope_key = ANY($1::varchar[])', [[key, expiredKey]])).rows).toEqual([{ scope_key: key }]);
        } finally { await client.query('ROLLBACK'); }
    });

    it('skips the maintenance batch while another database session owns its transaction lock', async () => {
        await seed();
        await writer.query('BEGIN');
        try {
            await writer.query("SELECT pg_advisory_xact_lock(hashtextextended('ag:shared-answer-retention:v1',0))");
            expect(await pruneExpiredSharedAnswers()).toBe(0);
        } finally { await writer.query('ROLLBACK'); }
    });

    it('enforces the persisted cadence across two committed database sessions and permits the next due batch', async () => {
        await seed();
        const original = (await client.query<{next_run_at: Date}>('SELECT next_run_at FROM shared_answer_retention_state WHERE id=1')).rows[0]!.next_run_at;
        const expiredKey = randomBytes(32).toString('hex');
        const insertExpired = () => client.query(`INSERT INTO shared_answer_cache(scope_key,answer,source_ids,sources_fingerprint,expires_at)
            SELECT $2,answer,source_ids,sources_fingerprint,TIMESTAMP '1900-01-01' FROM shared_answer_cache WHERE scope_key=$1`, [key, expiredKey]);
        const runOnWriter = () => {
            mockQuery.mockImplementationOnce(async (sql, params) => {
                const result = await writer.query(sql, params);
                return { rows: result.rows, rowCount: result.rowCount ?? 0 } as never;
            });
            return pruneExpiredSharedAnswers();
        };
        try {
            await client.query("UPDATE shared_answer_retention_state SET next_run_at=TIMESTAMPTZ '1970-01-01 00:00:00+00' WHERE id=1");
            await insertExpired();
            expect(await pruneExpiredSharedAnswers()).toBeGreaterThanOrEqual(1);
            expect((await client.query('SELECT scope_key FROM shared_answer_cache WHERE scope_key=$1', [expiredKey])).rowCount).toBe(0);
            await insertExpired();
            expect(await runOnWriter()).toBe(0);
            expect((await client.query('SELECT scope_key FROM shared_answer_cache WHERE scope_key=$1', [expiredKey])).rowCount).toBe(1);
            await client.query("UPDATE shared_answer_retention_state SET next_run_at=TIMESTAMPTZ '1970-01-01 00:00:00+00' WHERE id=1");
            expect(await runOnWriter()).toBeGreaterThanOrEqual(1);
            expect((await client.query('SELECT scope_key FROM shared_answer_cache WHERE scope_key=$1', [expiredKey])).rowCount).toBe(0);
        } finally {
            await client.query('DELETE FROM shared_answer_cache WHERE scope_key=$1', [expiredKey]);
            await client.query('UPDATE shared_answer_retention_state SET next_run_at=$1 WHERE id=1', [original]);
        }
    });

    it('rolls back both maintenance admission and deleted rows', async () => {
        await seed();
        const expiredKey = randomBytes(32).toString('hex');
        const original = (await client.query<{ next_run_at: Date }>('SELECT next_run_at FROM shared_answer_retention_state WHERE id=1')).rows[0]!.next_run_at;
        await client.query(`INSERT INTO shared_answer_cache(scope_key,answer,source_ids,sources_fingerprint,expires_at)
            SELECT $2,answer,source_ids,sources_fingerprint,TIMESTAMP '1900-01-01' FROM shared_answer_cache WHERE scope_key=$1`, [key, expiredKey]);
        try {
            await client.query('BEGIN');
            try {
                await client.query("UPDATE shared_answer_retention_state SET next_run_at=TIMESTAMPTZ '1970-01-01 00:00:00+00' WHERE id=1");
                expect(await pruneExpiredSharedAnswers()).toBeGreaterThanOrEqual(1);
                expect((await client.query('SELECT scope_key FROM shared_answer_cache WHERE scope_key=$1', [expiredKey])).rowCount).toBe(0);
            } finally { await client.query('ROLLBACK'); }
            expect((await client.query('SELECT scope_key FROM shared_answer_cache WHERE scope_key=$1', [expiredKey])).rowCount).toBe(1);
            expect((await client.query<{ next_run_at: Date }>('SELECT next_run_at FROM shared_answer_retention_state WHERE id=1')).rows[0]!.next_run_at).toEqual(original);
        } finally { await client.query('DELETE FROM shared_answer_cache WHERE scope_key=$1', [expiredKey]); }
    });

    it('prevents an older generation from overwriting a newer publication across sessions', async () => {
        const older = await knowledgeSourcesRevision(response().contextUsed);
        const newer = await knowledgeSourcesRevision(response().contextUsed);
        if (!older || !newer) throw new Error('Missing publication revision');
        expect(BigInt(newer.publicationOrder)).toBeGreaterThan(BigInt(older.publicationOrder));
        mockQuery.mockImplementationOnce(async (sql, params) => {
            const result = await writer.query(sql, params);
            return { rows: result.rows, rowCount: result.rowCount ?? 0 } as never;
        });
        await saveSharedAnswer(key, { ...response(), answer: longAnswer + 'Newer.' }, 7, newer);
        await saveSharedAnswer(key, { ...response(), answer: longAnswer + 'Older.' }, 7, older);
        expect(await findSharedAnswer(key)).toMatchObject({ answer: longAnswer + 'Newer.', cached: true });
        await saveSharedAnswer(key, { ...response(), answer: longAnswer + 'Replay.' }, 7, newer);
        expect(await findSharedAnswer(key)).toMatchObject({ answer: longAnswer + 'Newer.', cached: true });
        expect(await hits()).toBe(2);
    });

    it('saturates the integer hit counter without breaking a valid cache hit', async () => {
        await seed();
        await client.query('UPDATE shared_answer_cache SET hit_count=2147483647 WHERE scope_key=$1', [key]);
        await expect(findSharedAnswer(key)).resolves.toMatchObject({ answer: longAnswer, cached: true });
        expect(await hits()).toBe(2147483647);
    });

    it('recovers a locked eligible row once the competing writer commits', async () => {
        await seed();
        await writer.query('BEGIN');
        try {
            await writer.query('UPDATE shared_answer_cache SET hit_count=hit_count+1 WHERE scope_key=$1', [key]);
            mockQuery.mockImplementationOnce(async (sql, params) => {
                const result = await client.query(sql, params);
                expect(result.rows[0]?.busy).toBe(true);
                await writer.query('COMMIT');
                return { rows: result.rows, rowCount: result.rowCount ?? 0 } as never;
            });
            await expect(findSharedAnswer(key)).resolves.toMatchObject({ answer: longAnswer, cached: true });
            expect(await hits()).toBe(2);
        } finally { await writer.query('ROLLBACK'); }
    });

    it('does not wait behind an uncommitted replacement or count the old answer', async () => {
        await seed();
        await writer.query('BEGIN');
        try {
            await writer.query('UPDATE shared_answer_cache SET answer=$2::jsonb WHERE scope_key=$1', [key, JSON.stringify({ ...response(), answer: longAnswer + 'Replacement.' })]);
            await expect(findSharedAnswer(key)).resolves.toBeNull();
            expect(await hits()).toBe(0);
            await writer.query('COMMIT');
        } catch (error) {
            await writer.query('ROLLBACK');
            throw error;
        }
        expect(await findSharedAnswer(key)).toMatchObject({ answer: longAnswer + 'Replacement.', cached: true });
        expect(await hits()).toBe(1);
    });
});
