import express from 'express';
import request from 'supertest';
import { query } from '@/services/databaseService';
import { getPrincipalTenantId } from '@/services/dataGovernanceService';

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
jest.mock('@/services/databaseService', () => ({
    query: jest.fn(async (sql: string) =>
        String(sql).includes('SELECT region FROM users') ? { rows: [{ region: 'Northern Region (Mzuzu)' }] } : { rows: [] }),
}));
jest.mock('@/services/dataGovernanceService', () => ({ getPrincipalTenantId: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

import verificationFraudRouter from '@/routes/verificationFraud';

const app = express();
app.use(express.json());
app.use('/verification', verificationFraudRouter);

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';

/** The SQL and parameters of the recorded-alerts query and the visit-evidence query. */
function fraudQueries() {
    const calls = jest.mocked(query).mock.calls.map(([sql, params]) => ({ sql: String(sql), params }));
    return {
        alerts: calls.find(call => call.sql.includes('FROM alerts'))!,
        visits: calls.find(call => call.sql.includes('FROM visits v'))!,
    };
}

describe('fraud alerts: whose visits each person sees', () => {
    beforeEach(() => jest.mocked(query).mockClear());

    it("shows a regional manager only the visits of farmers in their region and organisation", async () => {
        jest.mocked(getPrincipalTenantId).mockResolvedValue(ORG);
        const res = await request(app).get('/verification/fraud-alerts').set('X-Test-Role', 'regional_manager').set('X-Test-User', 'rm-mzuzu');
        expect(res.status).toBe(200);
        const { alerts, visits } = fraudQueries();
        expect(alerts.params).toEqual([ORG]);
        expect(visits.sql).toContain('EXISTS (SELECT 1 FROM farmers scope_f WHERE scope_f.id = v.farmer_id');
        expect(visits.sql).toContain('scope_f.region = $1');
        expect(visits.sql).toContain('scope_f.tenant_id = (SELECT org_u.tenant_id FROM users org_u WHERE org_u.id = $2');
        expect(visits.params).toEqual(['Northern Region (Mzuzu)', 'rm-mzuzu']);
        expect(visits.sql).not.toContain('f.tenant_id = $1 OR');
    });

    it('shows a regional manager with no organisation on record no recorded alerts', async () => {
        jest.mocked(getPrincipalTenantId).mockResolvedValue(null);
        await request(app).get('/verification/fraud-alerts').set('X-Test-Role', 'regional_manager').set('X-Test-User', 'rm-orphan');
        const { alerts, visits } = fraudQueries();
        expect(alerts.sql).toContain('AND FALSE');
        expect(alerts.params).toEqual([]);
        expect(visits.sql).toContain('scope_f.tenant_id = (SELECT org_u.tenant_id');
    });

    it("keeps an administrator's view as it was: their organisation, or everything without one", async () => {
        jest.mocked(getPrincipalTenantId).mockResolvedValue(ORG);
        await request(app).get('/verification/fraud-alerts');
        let { alerts, visits } = fraudQueries();
        expect(alerts.params).toEqual([ORG]);
        expect(visits.sql).toContain('AND (f.tenant_id = $1 OR v.tenant_id = $1)');
        expect(visits.params).toEqual([ORG]);

        jest.mocked(query).mockClear();
        jest.mocked(getPrincipalTenantId).mockResolvedValue(null);
        await request(app).get('/verification/fraud-alerts');
        ({ alerts, visits } = fraudQueries());
        expect(alerts.sql).not.toContain('AND FALSE');
        expect(visits.sql).toContain('AND TRUE');
        expect(visits.params).toEqual([]);
    });
});
