import express from 'express';
import request from 'supertest';
import { query } from '@/services/databaseService';

jest.mock('@/middleware/authorize', () => {
    const { isUserRole } = jest.requireActual<typeof import('@/middleware/authorize')>('@/middleware/authorize');
    return {
        authorize: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
            const role = req.header('X-Test-Role');
            // An unknown role fails the test instead of reaching the route as a bare string.
            if (role !== undefined && !isUserRole(role)) return next(new Error(`Unsupported X-Test-Role: ${role}`));
            req.user = { userId: req.header('X-Test-User') ?? 'user-1', role: role ?? 'admin', email: 'x@example.org' };
            next();
        },
    };
});
jest.mock('@/services/databaseService', () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) }));
jest.mock('@/services/prismaService', () => ({ getPrisma: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

import activityTriageRouter from '@/routes/activityTriage';

const app = express();
app.use('/activities', activityTriageRouter);

describe('activity stream: whose messages a regional manager sees', () => {
    it("matches the manager's organisation as well as their region, in both the SMS and the chat streams", async () => {
        const res = await request(app).get('/activities/triage').set('X-Test-Role', 'regional_manager').set('X-Test-User', 'rm-mzuzu');
        expect(res.status).toBe(200);
        const streams = jest.mocked(query).mock.calls.filter(([sql]) => String(sql).includes('JOIN users mgr ON mgr.id = $1'));
        expect(streams).toHaveLength(2);
        for (const [sql, params] of streams) {
            expect(String(sql)).toContain('f2.region = mgr.region AND f2.tenant_id = mgr.tenant_id');
            expect(params).toEqual(['rm-mzuzu']);
        }
    });
});
