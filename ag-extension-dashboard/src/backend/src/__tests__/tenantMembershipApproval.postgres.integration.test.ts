import { randomUUID, createHash } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { approveOfficerMembership } from '@/services/tenantMembershipApproval';
import { entryHashSql } from '@/services/audit/auditChain';
import { addToSet } from '@/services/sharedState';

const mockDb: { pool: Pool | null; abortBeforeCommit: boolean } = { pool: null, abortBeforeCommit: false };
jest.mock('@/services/databaseService', () => ({
    query: (sql: string, params: unknown[]) => mockDb.pool!.query(sql, params),
    withTransaction: async (fn: (client: PoolClient) => Promise<unknown>) => {
        const client = await mockDb.pool!.connect();
        try {
            await client.query('BEGIN');
            const result = await fn(client);
            if (mockDb.abortBeforeCommit) throw new Error('injected pre-commit failure');
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally { client.release(); }
    },
}));
jest.mock('@/services/sharedState', () => ({
    addToSet: jest.fn().mockResolvedValue(undefined),
    inSet: jest.fn().mockResolvedValue(false),
}));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const tenant = randomUUID(), root = randomUUID(), manager = randomUUID();
const subjects: string[] = [];
const db = () => mockDb.pool!;
async function seedOfficer() {
    const id = randomUUID();
    subjects.push(id);
    await db().query(`INSERT INTO users(id,email,password_hash,first_name,last_name,role,is_active,is_demo,email_verified)
        VALUES($1,$2,'x','Synthetic','Officer','extension_officer',true,false,true)`, [id, id + '@example.org']);
    const hash = createHash('sha256').update(id).digest('hex');
    await db().query("INSERT INTO user_sessions(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')", [id, hash]);
    return { userId: id, tenantId: tenant, managerId: manager, hash };
}
async function state(id: string) {
    const { rows } = await db().query(`SELECT u.tenant_id,u.manager_id,u.region,
        (SELECT count(*)::int FROM tenant_memberships WHERE user_id=u.id) AS memberships,
        (SELECT count(*)::int FROM analytics_events WHERE event_type='tenant_membership_approved' AND metadata->>'subjectUserId'=u.id::text) AS events,
        (SELECT count(*)::int FROM audit_logs WHERE action='tenant_membership_approved' AND request_body->>'subjectUserId'=u.id::text) AS audit_entries,
        (SELECT count(*)::int FROM user_sessions WHERE user_id=u.id AND is_revoked=true) AS revoked
        FROM users u WHERE u.id=$1`, [id]);
    return rows[0];
}

(url ? describe : describe.skip)('membership approval on migrated PostgreSQL', () => {
    beforeAll(async () => {
        mockDb.pool = new Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 5000, statement_timeout: 8000 });
        await db().query('INSERT INTO tenants(id,name) VALUES($1,$2)', [tenant, 'Synthetic onboarding tenant']);
        for (const [id, role, global] of [[root, 'admin', true], [manager, 'regional_manager', false]] as const) {
            await db().query(`INSERT INTO users(id,email,password_hash,first_name,last_name,role,tenant_id,region,is_system_admin,is_active,is_demo,email_verified)
                VALUES($1,$2,'x','Synthetic','Actor',$3,$4,'Central',$5,true,false,true)`, [id,id+'@example.org',role,tenant,global]);
        }
    });
    beforeEach(() => { mockDb.abortBeforeCommit = false; jest.clearAllMocks(); });
    afterAll(async () => {
        if (!mockDb.pool) return;
        try {
            // Keep successful synthetic hash-chain entries intact in the disposable
            // CI database; deleting middle entries would invalidate the audit chain.
            await db().query('DELETE FROM analytics_events WHERE user_id=$1', [root]);
            await db().query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[...subjects, root, manager]]);
            await db().query('DELETE FROM tenants WHERE id=$1', [tenant]);
        } finally { await db().end(); }
    });
    it('commits membership, governance, hash-chain evidence and session revocation together', async () => {
        const { hash, ...input } = await seedOfficer();
        const approved = await approveOfficerMembership(root, input);
        expect(await state(input.userId)).toMatchObject({ tenant_id: tenant, manager_id: manager, region: 'Central', memberships: 1, events: 1, audit_entries: 1, revoked: 1 });
        const { rows } = await db().query(`SELECT a.entry_hash = ${entryHashSql('a')} AS hash_ok, a.chain_seq IS NOT NULL AS chained
            FROM audit_logs a WHERE a.action='tenant_membership_approved' AND a.resource_id=$1`, [approved.membershipId]);
        expect(rows).toEqual([{ hash_ok: true, chained: true }]);
        expect(addToSet).toHaveBeenCalledWith('session:revoked', hash, expect.any(Number));
    }, 15000);
    it('rolls back all writes and suppresses cache publication on failure before commit', async () => {
        const { hash, ...input } = await seedOfficer();
        mockDb.abortBeforeCommit = true;
        await expect(approveOfficerMembership(root, input)).rejects.toThrow('injected pre-commit failure');
        expect(await state(input.userId)).toMatchObject({ tenant_id: null, manager_id: null, memberships: 0, events: 0, audit_entries: 0, revoked: 0 });
        expect(addToSet).not.toHaveBeenCalledWith('session:revoked', hash, expect.any(Number));
    }, 15000);
    it('serializes competing approvals on separate pooled connections', async () => {
        const { hash, ...input } = await seedOfficer();
        const results = await Promise.allSettled([approveOfficerMembership(root, input), approveOfficerMembership(root, input)]);
        expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.find(result => result.status === 'rejected');
        expect(rejected).toMatchObject({ status: 'rejected', reason: { status: 409 } });
        expect(await state(input.userId)).toMatchObject({ memberships: 1, events: 1, audit_entries: 1, revoked: 1 });
        expect(addToSet).toHaveBeenCalledTimes(1);
        expect(addToSet).toHaveBeenCalledWith('session:revoked', hash, expect.any(Number));
    }, 15000);
});
