import express from 'express';
import request from 'supertest';
import { query } from '@/services/databaseService';

/**
 * SMS history is read through the one shared rule for whose farmers a person sees (farmerScopeSql),
 * so a manager keeps to their own organisation, and a manager with no region on record sees none.
 */
const viewer: { userId: string; role: string } = { userId: 'mgr-1', role: 'regional_manager' };

jest.mock('@/services/databaseService', () => ({ query: jest.fn(), getPool: jest.fn() }));
jest.mock('@/middleware/authorize', () => ({
    authorize: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        req.user = { userId: viewer.userId, role: viewer.role as 'regional_manager', email: 'staff@example.org' };
        next();
    },
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import smsRouter from '@/routes/sms';

const app = express();
app.use(express.json());
app.use('/sms', smsRouter);
const mockQuery = query as jest.Mock;

describe('GET /sms/history: whose messages each person reads', () => {
    beforeEach(() => {
        mockQuery.mockReset();
        // First the manager's region, then the history itself.
        mockQuery.mockImplementation((sql: string) =>
            Promise.resolve({ rows: sql.startsWith('SELECT region FROM users') ? [{ region: viewer.role === 'regional_manager' ? 'Central' : null }] : [] }));
    });

    const historyCall = () => mockQuery.mock.calls.find(([sql]: [string]) => sql.includes('FROM sms_history')) as [string, unknown[]];

    it('keeps a manager to farmers of their region in their own organisation', async () => {
        viewer.userId = 'mgr-1'; viewer.role = 'regional_manager';
        expect((await request(app).get('/sms/history?farmerId=farm-1')).status).toBe(200);
        const [sql, params] = historyCall();
        expect(sql).toContain('sh.farmer_id IN (SELECT sf.id FROM farmers sf WHERE');
        expect(sql).toContain('sf.region = $1');
        expect(sql).toContain('org_u.id = $2');
        expect(params).toEqual(['Central', 'mgr-1', 'farm-1']);
    });

    it('shows a manager with no region on record no one\'s history, instead of everyone\'s', async () => {
        viewer.userId = 'mgr-2'; viewer.role = 'regional_manager';
        mockQuery.mockImplementation((sql: string) => Promise.resolve({ rows: sql.startsWith('SELECT region FROM users') ? [{ region: null }] : [] }));
        await request(app).get('/sms/history');
        const [sql, params] = historyCall();
        expect(sql).toContain('sf.region = $1');
        expect(params[0]).toBeNull();
    });

    it('keeps an officer to their own farmers', async () => {
        viewer.userId = 'off-1'; viewer.role = 'extension_officer';
        await request(app).get('/sms/history');
        const [sql, params] = historyCall();
        expect(sql).toContain('sf.assigned_officer_id = $1');
        expect(params).toEqual(['off-1']);
    });

    it('shows an administrator every farmer\'s history', async () => {
        viewer.userId = 'admin-1'; viewer.role = 'admin';
        await request(app).get('/sms/history');
        const [sql, params] = historyCall();
        expect(sql).not.toContain('FROM farmers sf');
        expect(params).toEqual([]);
    });
});
