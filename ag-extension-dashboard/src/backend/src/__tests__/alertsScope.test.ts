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
            req.user = { userId: req.header('X-Test-User') ?? 'user-1', role: role ?? 'admin', email: 'x@example.org', isDemo: req.header('X-Test-Demo') === 'yes' };
            next();
        },
    };
});
jest.mock('@/services/databaseService', () => ({
    query: jest.fn(async (sql: string) => {
        if (String(sql).includes('SELECT region FROM users')) return { rows: [{ region: 'Northern Region (Mzuzu)' }] };
        if (String(sql).includes('UPDATE alerts')) return { rows: [], rowCount: 1 };
        return { rows: [] };
    }),
}));
jest.mock('@/services/dataGovernanceService', () => ({ getPrincipalTenantId: jest.fn() }));
jest.mock('@/services/alerts/alertReview', () => ({ alertsToReview: jest.fn(), sendReviewedAlert: jest.fn(), MESSAGE_MAX: 1000 }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

import alertsRouter from '@/routes/alerts';

const app = express();
app.use(express.json());
app.use('/alerts', alertsRouter);

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const ALERT = 'bbbbbbbb-0000-4000-8000-000000000001';
// What every non-administrator's alert scope is made of: their organisation's broadcasts, and
// alerts naming a farmer they may see, listing only those farmers.
const BROADCASTS = 'COALESCE(cardinality(affected_farmers), 0) = 0 AND tenant_id = $';
const LISTED_FARMERS = 'ARRAY(SELECT named.id FROM unnest(affected_farmers) WITH ORDINALITY AS named(id, position) WHERE EXISTS (SELECT 1 FROM farmers scope_f WHERE scope_f.id = named.id';

/** The SQL and parameters of the one query on the alerts table. */
function alertsQuery() {
    const call = jest.mocked(query).mock.calls.map(([sql, params]) => ({ sql: String(sql).replace(/\s+/g, ' '), params }))
        .find(each => /FROM alerts|UPDATE alerts/.test(each.sql));
    if (!call) throw new Error('the alerts table was not queried');
    return call;
}

describe('alerts: which alerts, and which of their farmers, each person sees', () => {
    beforeEach(() => {
        jest.mocked(query).mockClear();
        jest.mocked(getPrincipalTenantId).mockResolvedValue(ORG);
    });

    it('shows a regional manager the broadcasts and the alerts about farmers in their region, listing only those farmers', async () => {
        const res = await request(app).get('/alerts').set('X-Test-Role', 'regional_manager').set('X-Test-User', 'rm-mzuzu');
        expect(res.status).toBe(200);
        const { sql, params } = alertsQuery();
        expect(sql).toContain(`${LISTED_FARMERS} AND `);
        expect(sql).toContain(`${BROADCASTS}1`);
        expect(sql).toContain('OR EXISTS (SELECT 1 FROM unnest(affected_farmers) AS named(id) WHERE EXISTS (SELECT 1 FROM farmers scope_f WHERE scope_f.id = named.id');
        expect(sql).toContain('scope_f.tenant_id IS NOT DISTINCT FROM alerts.tenant_id');
        expect(sql).toContain('scope_f.region = $2');
        expect(sql).toContain('scope_f.tenant_id = (SELECT org_u.tenant_id FROM users org_u WHERE org_u.id = $3');
        expect(params).toEqual([ORG, 'Northern Region (Mzuzu)', 'rm-mzuzu']);
        // Not every alert of the organisation, as before: the hourly weather alerts name every farm in an area.
        expect(sql).not.toMatch(/WHERE is_active = true AND \(tenant_id = \$1\)/);
        // Only alerts in force: a weather alert drops off the day after the day it forecast.
        expect(sql).toContain('WHERE is_active = true AND (expires_at IS NULL OR expires_at > NOW()) AND ((');
    });

    it('shows an officer the alerts about their own farmers, and a farmer only the alerts about themselves', async () => {
        await request(app).get('/alerts').set('X-Test-Role', 'extension_officer').set('X-Test-User', 'officer-1');
        expect(alertsQuery().sql).toContain('scope_f.assigned_officer_id = $2');
        expect(alertsQuery().params).toEqual([ORG, 'officer-1']);
        jest.mocked(query).mockClear();
        await request(app).get('/alerts').set('X-Test-Role', 'farmer').set('X-Test-User', 'farmer-1');
        const farmer = alertsQuery();
        expect(farmer.sql).toContain(`${LISTED_FARMERS} AND `);
        expect(farmer.sql).toContain('scope_f.user_id = $2');
        expect(farmer.params).toEqual([ORG, 'farmer-1']);
    });

    it('shows an administrator every alert with all its farmers', async () => {
        const res = await request(app).get('/alerts').set('X-Test-Role', 'admin');
        expect(res.status).toBe(200);
        const { sql, params } = alertsQuery();
        expect(sql).toContain('location, affected_farmers AS affected_farmers, triggered_at');
        expect(sql).toContain('WHERE is_active = true AND (expires_at IS NULL OR expires_at > NOW()) ORDER BY triggered_at DESC');
        expect(params).toEqual([]);
    });

    it('refuses staff with no organisation on record, and shows such a farmer only the alerts about them', async () => {
        jest.mocked(getPrincipalTenantId).mockResolvedValue(null);
        for (const role of ['regional_manager', 'extension_officer']) {
            const res = await request(app).get('/alerts').set('X-Test-Role', role).set('X-Test-User', 'orphan');
            expect(res.status).toBe(403);
        }
        expect(jest.mocked(query).mock.calls.some(([sql]) => String(sql).includes('FROM alerts'))).toBe(false);
        const farmer = await request(app).get('/alerts').set('X-Test-Role', 'farmer').set('X-Test-User', 'farmer-orphan');
        expect(farmer.status).toBe(200);
        const { sql, params } = alertsQuery();
        expect(sql).not.toContain('tenant_id = $');
        expect(sql).toContain('scope_f.user_id = $1');
        expect(params).toEqual(['farmer-orphan']);
    });

    it('shows a demo session no broadcasts, only the alerts about the demo farmers it may see', async () => {
        await request(app).get('/alerts').set('X-Test-Role', 'extension_officer').set('X-Test-User', 'demo-officer').set('X-Test-Demo', 'yes');
        const { sql, params } = alertsQuery();
        expect(sql).not.toContain(BROADCASTS);
        expect(sql).toContain('scope_f.assigned_officer_id = $1');
        expect(sql).toMatch(/COALESCE\("?scope_f"?\.is_demo, false\) = true/);
        expect(params).toEqual(['demo-officer']);
    });

    it('lets an officer resolve only an alert they see, and answers 404 for an id that is not one', async () => {
        const res = await request(app).patch(`/alerts/${ALERT}/resolve`).set('X-Test-Role', 'extension_officer').set('X-Test-User', 'officer-1');
        expect(res.status).toBe(200);
        const { sql, params } = alertsQuery();
        expect(sql).toContain(`WHERE id = $1 AND ((${BROADCASTS}2)`);
        expect(sql).toContain('scope_f.assigned_officer_id = $3');
        expect(params).toEqual([ALERT, ORG, 'officer-1']);
        jest.mocked(query).mockClear();
        const unknown = await request(app).patch('/alerts/not-an-id/resolve').set('X-Test-Role', 'extension_officer').set('X-Test-User', 'officer-1');
        expect(unknown.status).toBe(404);
        expect(jest.mocked(query)).not.toHaveBeenCalled();
    });
});
