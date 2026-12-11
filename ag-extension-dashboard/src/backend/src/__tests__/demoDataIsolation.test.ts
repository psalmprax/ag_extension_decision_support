import express from 'express';
import request from 'supertest';
import fieldsRouter from '@/routes/fields';
import analyticsRouter from '@/routes/analytics';
import { getPrisma } from '@/services/prismaService';
import { query } from '@/services/databaseService';
import { cacheGet } from '@/services/cacheService';

jest.mock('@/middleware/authorize', () => ({
    authorize: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        req.user = {
            userId: req.header('X-Test-User') ?? 'demo-officer',
            role: (req.header('X-Test-Role') ?? 'admin') as NonNullable<express.Request['user']>['role'],
            email: 'test@example.com',
            isDemo: req.header('X-Test-Demo') === 'true',
        };
        next();
    },
}));
jest.mock('@/services/prismaService', () => ({ getPrisma: jest.fn() }));
jest.mock('@/services/databaseService', () => ({
    getPool: jest.fn(() => ({})),
    query: jest.fn().mockResolvedValue({ rows: [] }),
}));
jest.mock('@/services/cacheService', () => ({
    cacheGet: jest.fn().mockResolvedValue(null),
    cacheSet: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/services/dataGovernanceService', () => ({
    getPrincipalTenantId: jest.fn().mockResolvedValue(null),
}));
jest.mock('@/utils/logger', () => ({
    logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

const app = express();
app.use(express.json());
app.use('/fields', fieldsRouter);
app.use('/analytics', analyticsRouter);

describe('Demo and live data separation', () => {
    beforeEach(() => jest.clearAllMocks());

    it.each([
        ['post', '/fields'],
        ['put', '/fields/field-1'],
        ['delete', '/fields/field-1'],
        ['post', '/fields/field-1/cycles'],
        ['patch', '/fields/field-1/cycles/cycle-1'],
    ] as const)('rejects demo %s %s before touching the database', async (method, path) => {
        const response = await request(app)[method](path).set('X-Test-Demo', 'true').send({});
        expect(response.status).toBe(403);
        expect(response.body.error).toContain('read-only');
        expect(getPrisma).not.toHaveBeenCalled();
    });

    it('does not change validation behavior for ordinary field users', async () => {
        const response = await request(app).post('/fields').send({});
        expect(response.status).toBe(400);
    });

    it('rejects demo access to live dashboard data before database/cache access', async () => {
        const response = await request(app).get('/analytics/dashboard').set('X-Test-Demo', 'true');
        expect(response.status).toBe(403);
        expect(query).not.toHaveBeenCalled();
        expect(cacheGet).not.toHaveBeenCalled();
    });

    it('excludes seeded demo farmers and dependent records throughout live dashboard queries', async () => {
        const response = await request(app).get('/analytics/dashboard');
        expect(response.status).toBe(200);
        const queries = jest.mocked(query).mock.calls.map(([sql]) => String(sql));
        expect(queries.length).toBeGreaterThan(10);
        for (const sql of queries) {
            expect(sql).toContain('is_demo');
        }
        expect(cacheGet).toHaveBeenCalledWith('analytics:dashboard:live-v2:0:legacy:global');
    });

    it('excludes demo records from performance aggregates and officer joins', async () => {
        const response = await request(app).get('/analytics/performance');
        expect(response.status).toBe(200);
        const queries = jest.mocked(query).mock.calls.map(([sql]) => String(sql));
        for (const sql of queries) expect(sql).toContain('is_demo');
        const officerQuery = queries.find(sql => sql.includes('LEFT JOIN visits'));
        expect(officerQuery).toContain('live_f.id = v.farmer_id');
        expect(officerQuery).toContain('live_f.id = c.farmer_id');
        const replyQuery = queries.find(sql => sql.includes('replies.first_reply - farmer.first_message'));
        expect(replyQuery).toContain("m.role IN ('user', 'farmer')");
        expect(replyQuery).toContain("m.role IN ('assistant', 'officer')");
        expect(replyQuery).toContain('m.created_at >= farmer.first_message');
        expect(replyQuery).toContain('farmer.first_message > NOW()');
        expect(replyQuery).toContain('replies.first_reply IS NOT NULL');
        const followUpQuery = queries.find(sql => sql.includes('v.follow_up_required = true'));
        expect(followUpQuery).toContain('v.completed_at > NOW()');
        const timelineQuery = queries.find(sql => sql.includes('GROUP BY DATE(created_at)'));
        expect(timelineQuery).toContain('SELECT v.completed_at as created_at');
        expect(timelineQuery).toContain('SELECT c.created_at,');
        expect(cacheGet).toHaveBeenCalledWith('analytics:performance:live-v4:legacy:admin:month:all:all');
    });

    it("names only an officer's own region and organisation in the per-officer figures, cached for them alone", async () => {
        for (const userId of ['officer-mzuzu', 'officer-nakuru']) {
            const response = await request(app).get('/analytics/performance').set('X-Test-Role', 'extension_officer').set('X-Test-User', userId);
            expect(response.status).toBe(200);
            const officerCall = jest.mocked(query).mock.calls.find(([sql]) => String(sql).includes('LEFT JOIN visits'));
            expect(String(officerCall?.[0])).toContain('u.region = (SELECT me_u.region FROM users me_u WHERE me_u.id = $1)');
            expect(String(officerCall?.[0])).toContain('u.tenant_id = (SELECT me_u.tenant_id FROM users me_u WHERE me_u.id = $1 AND me_u.is_active = true)');
            expect(officerCall?.[1]).toEqual([userId]);
            expect(cacheGet).toHaveBeenLastCalledWith(`analytics:performance:live-v4:${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}:extension_officer:${userId}:month:all:all`);
            jest.mocked(query).mockClear();
        }
    });
});
