import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

const databaseUrl = process.env.DECISION_CASES_TEST_DATABASE_URL ?? process.env.RAG_INTEGRITY_TEST_DATABASE_URL;
const schema = `decision_case_test_${process.pid}`;
const FARMER = '11111111-1111-4111-8111-111111111111';
const CASE = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const caseMigration = readFileSync(
    path.resolve(__dirname, '../../prisma/migrations/20261211100000_decision_cases/migration.sql'),
    'utf8',
);

(databaseUrl ? describe : describe.skip)('decision-case integrity on PostgreSQL', () => {
    let firstClient: Client;
    let secondClient: Client;

    beforeAll(async () => {
        firstClient = new Client({ connectionString: databaseUrl });
        secondClient = new Client({ connectionString: databaseUrl });
        await Promise.all([firstClient.connect(), secondClient.connect()]);
        await firstClient.query(`CREATE SCHEMA ${schema}`);
        const setSchema = `SET search_path TO ${schema}, public`;
        await Promise.all([firstClient.query(setSchema), secondClient.query(setSchema)]);
        await firstClient.query(`
            CREATE TABLE tenants (id uuid PRIMARY KEY);
            CREATE TABLE users (id uuid PRIMARY KEY);
            CREATE TABLE farmers (
                id uuid PRIMARY KEY, tenant_id uuid, is_active boolean, is_demo boolean NOT NULL DEFAULT false
            );
            CREATE TABLE fields (id uuid PRIMARY KEY, farmer_id uuid);
        `);
        await firstClient.query(caseMigration);
        await firstClient.query('INSERT INTO tenants (id) VALUES ($1)', ['44444444-4444-4444-8444-444444444444']);
        await firstClient.query('INSERT INTO users (id) VALUES ($1)', [USER]);
        await firstClient.query(
            'INSERT INTO farmers (id, tenant_id, is_active, is_demo) VALUES ($1, $2, true, false)',
            [FARMER, '44444444-4444-4444-8444-444444444444'],
        );
        await firstClient.query(
            'INSERT INTO decision_cases (id, farmer_id, tenant_id, crop, problem, opened_by) VALUES ($1, $2, $3, $4, $5, $6)',
            [CASE, FARMER, '44444444-4444-4444-8444-444444444444', 'maize', 'leaf rust', USER],
        );
    });

    afterAll(async () => {
        await Promise.all([firstClient.end(), secondClient.end()]);
        const cleanup = new Client({ connectionString: databaseUrl });
        await cleanup.connect();
        await cleanup.query(`DROP SCHEMA ${schema} CASCADE`);
        await cleanup.end();
    });

    async function append(client: Client, summary: string) {
        await client.query('BEGIN');
        await client.query('SELECT id FROM farmers WHERE id = $1 FOR UPDATE', [FARMER]);
        await client.query('SELECT id FROM decision_cases WHERE id = $1 FOR UPDATE', [CASE]);
        const { rows } = await client.query(
            `WITH previous AS (
               SELECT seq, entry_hash FROM decision_events
                WHERE case_id = $1 ORDER BY seq DESC LIMIT 1
             ), next_event AS (
               SELECT COALESCE((SELECT seq FROM previous), 0) + 1 AS seq,
                      (SELECT entry_hash FROM previous) AS prev_hash,
                      now()::timestamp(6) AS created_at
             )
             INSERT INTO decision_events
               (case_id, seq, kind, detail, actor_key, actor_role, summary, created_at, prev_hash, entry_hash)
             SELECT $1::uuid, n.seq, 'note', $2::jsonb, $3::uuid, 'extension_officer', $4,
                    n.created_at, n.prev_hash,
                    encode(sha256(convert_to(jsonb_build_array(
                      $1::uuid, n.seq, n.prev_hash, 'note'::varchar, NULL::varchar, NULL::uuid,
                      $2::jsonb, $3::uuid, 'extension_officer'::varchar, $4::varchar, n.created_at
                    )::text, 'UTF8')), 'hex')
               FROM next_event n
             RETURNING seq, prev_hash, entry_hash`,
            [CASE, JSON.stringify({ summary }), USER, summary],
        );
        await client.query('COMMIT');
        return rows[0] as { seq: number; prev_hash: string | null; entry_hash: string };
    }

    it('serializes concurrent events and preserves the hash chain', async () => {
        const [first, second] = await Promise.all([
            append(firstClient, 'first'), append(secondClient, 'second'),
        ]);
        const ordered = [first, second].sort((a, b) => a.seq - b.seq);
        expect(ordered.map(event => event.seq)).toEqual([1, 2]);
        expect(ordered[0]?.prev_hash).toBeNull();
        expect(ordered[1]?.prev_hash).toBe(ordered[0]?.entry_hash);

        await expect(firstClient.query(
            'UPDATE decision_events SET summary = $1 WHERE case_id = $2 AND seq = 1',
            ['mutated', CASE],
        )).rejects.toThrow('append-only');
    });

    it('cascades event deletion while retaining a content-free deletion tombstone', async () => {
        await firstClient.query('BEGIN');
        await firstClient.query(`SELECT set_config('app.case_deletion_reason', 'farmer_data_erasure', true)`);
        await firstClient.query('DELETE FROM decision_cases WHERE id = $1', [CASE]);
        await firstClient.query('COMMIT');

        const events = await firstClient.query('SELECT count(*)::int AS count FROM decision_events WHERE case_id = $1', [CASE]);
        const deletions = await firstClient.query(
            'SELECT case_id, reason FROM decision_case_deletions WHERE case_id = $1',
            [CASE],
        );
        expect(events.rows[0]?.count).toBe(0);
        expect(deletions.rows).toEqual([{ case_id: CASE, reason: 'farmer_data_erasure' }]);
    });
});
