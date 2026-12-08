import express from 'express';
import request from 'supertest';
import router from '@/routes/decisionCases';

const FARMER = '11111111-1111-4111-8111-111111111111';
const CASE = '22222222-2222-4222-8222-222222222222';
const OUTCOME = '33333333-3333-4333-8333-333333333333';
const mockClientQuery = jest.fn();
const mockCanSeeFarmer = jest.fn();

jest.mock('@/middleware/authorize', () => ({
    authorize: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        req.user = { userId: 'officer-1', email: 'officer@example.test', role: 'extension_officer', isDemo: false };
        next();
    },
}));
jest.mock('@/services/databaseService', () => ({
    withTransaction: (callback: (client: import('pg').PoolClient) => Promise<unknown>) =>
        callback({ query: (...args: unknown[]) => mockClientQuery(...args) } as never),
}));
jest.mock('@/services/access/farmerScope', () => ({
    canSeeFarmer: (...args: unknown[]) => mockCanSeeFarmer(...args),
    farmerScopeSql: jest.fn().mockResolvedValue({ sql: 'true', params: [] }),
    principalOf: () => ({ userId: 'officer-1', role: 'extension_officer', isDemo: false }),
}));
jest.mock('@/services/audit/auditChain', () => ({ appendChainedAuditEntry: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));

const app = express();
app.use(express.json());
app.use('/decision-cases', router);

function caseRow(overrides: Record<string, unknown> = {}) {
    return {
        id: CASE, farmer_id: FARMER, field_id: null, tenant_id: 'tenant-1',
        crop: 'maize', problem: 'leaf rust', status: 'open',
        opened_at: new Date('2026-01-01T00:00:00Z'), closed_at: null,
        is_active: true, is_demo: false, ...overrides,
    };
}

describe('enabled decision-case mutation routes', () => {
    beforeEach(() => {
        process.env.DECISION_CASES_ENABLED = 'true';
        jest.clearAllMocks();
        mockCanSeeFarmer.mockResolvedValue(true);
        mockClientQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
            if (sql.includes('FOR SHARE')) {
                return { rows: [{ id: FARMER, tenant_id: 'tenant-1', district: 'North', is_active: true, is_demo: false }], rowCount: 1 };
            }
            if (sql.includes('SELECT id FROM farmers') && sql.includes('FOR UPDATE')) {
                return { rows: [{ id: FARMER }], rowCount: 1 };
            }
            if (sql.includes('SELECT 1 FROM farmers')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
            if (sql.includes('SELECT dc.*, f.is_active')) return { rows: [caseRow()], rowCount: 1 };
            if (sql.includes('SELECT farmer_id FROM recommendation_outcomes')) {
                return { rows: [{ farmer_id: FARMER }], rowCount: 1 };
            }
            if (sql.includes('SELECT EXISTS')) return { rows: [{ exists: true }], rowCount: 1 };
            if (sql.includes('INSERT INTO decision_cases')) {
                return { rows: [{ ...caseRow(), opened_at: new Date('2026-01-01T00:00:00Z') }], rowCount: 1 };
            }
            if (sql.includes('WITH previous AS')) {
                return {
                    rows: [{
                        id: '44444444-4444-4444-8444-444444444444', case_id: CASE,
                        seq: 1, kind: params[1], ref_table: params[2], ref_id: params[3],
                        detail: params[4] ? JSON.parse(String(params[4])) : null,
                        actor_key: 'officer-1', actor_role: 'extension_officer',
                        summary: params[7], entry_hash: 'a'.repeat(64),
                    }],
                    rowCount: 1,
                };
            }
            return { rows: [], rowCount: 1 };
        });
    });

    afterAll(() => {
        delete process.env.DECISION_CASES_ENABLED;
    });

    it('opens and appends a case event through the enabled routes', async () => {
        const opened = await request(app)
            .post(`/decision-cases/farmers/${FARMER}`)
            .send({ crop: 'maize', problem: 'leaf rust' })
            .expect(201);
        expect(opened.body.data.farmer_id).toBe(FARMER);

        await request(app)
            .post(`/decision-cases/cases/${CASE}/events`)
            .send({ kind: 'note', summary: 'Recorded note' })
            .expect(201);

        const queries = mockClientQuery.mock.calls.map(([sql]) => String(sql));
        const farmerLock = queries.findIndex(sql => sql.includes('SELECT id FROM farmers') && sql.includes('FOR UPDATE'));
        const caseLock = queries.findIndex(sql => sql.includes('FOR UPDATE OF dc'));
        expect(farmerLock).toBeGreaterThan(-1);
        expect(caseLock).toBeGreaterThan(farmerLock);
    });

    it('returns 404 when the officer cannot see the farmer', async () => {
        mockCanSeeFarmer.mockResolvedValue(false);

        await request(app)
            .post(`/decision-cases/cases/${CASE}/events`)
            .send({ kind: 'note', summary: 'Recorded note' })
            .expect(404);
        expect(mockClientQuery.mock.calls.some(([sql]) => String(sql).includes('FOR UPDATE OF dc'))).toBe(false);
    });

    it('returns a conflict rather than a server error for a duplicate reference', async () => {
        mockClientQuery.mockImplementation(async (sql: string) => {
            if (sql.includes('SELECT dc.*, f.is_active')) return { rows: [caseRow()], rowCount: 1 };
            if (sql.includes('SELECT id FROM farmers') && sql.includes('FOR UPDATE')) return { rows: [{ id: FARMER }], rowCount: 1 };
            if (sql.includes('SELECT 1 FROM farmers')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
            if (sql.includes('SELECT farmer_id FROM visits')) return { rows: [{ farmer_id: FARMER }], rowCount: 1 };
            if (sql.includes('WITH previous AS')) {
                throw Object.assign(new Error('duplicate reference'), {
                    code: '23505', constraint: 'decision_events_case_ref_unique',
                });
            }
            return { rows: [], rowCount: 1 };
        });

        await request(app)
            .post(`/decision-cases/cases/${CASE}/events`)
            .send({
                kind: 'visit', refTable: 'visits', refId: OUTCOME,
                summary: 'Link visit',
            })
            .expect(409);
    });

    it('retains the selected outcome id in the close event when it is already linked', async () => {
        const response = await request(app)
            .post(`/decision-cases/cases/${CASE}/outcome`)
            .send({ grade: 4, recommendationOutcomeId: OUTCOME })
            .expect(200);
        const eventCall = mockClientQuery.mock.calls.find(([sql]) => String(sql).includes('WITH previous AS'));
        const params = eventCall?.[1] as unknown[];
        expect(params?.[2]).toBeNull();
        expect(JSON.parse(String(params?.[4]))).toMatchObject({ recommendationOutcomeId: OUTCOME, grade: 4 });
        expect(response.body.data.event.detail.recommendationOutcomeId).toBe(OUTCOME);
    });

    it.each([
        ['outcome', `/decision-cases/cases/${CASE}/outcome`, { grade: 3, recommendationOutcomeId: OUTCOME }],
        ['abandonment', `/decision-cases/cases/${CASE}/abandon`, { reason: 'No longer needed' }],
    ])('locks the farmer before the case during %s', async (_name, route, body) => {
        const response = await request(app).post(route).send(body).expect(200);
        expect(response.status).toBe(200);
        const queries = mockClientQuery.mock.calls.map(([sql]) => String(sql));
        const farmerLock = queries.findIndex(sql => sql.includes('SELECT id FROM farmers') && sql.includes('FOR UPDATE'));
        const caseLock = queries.findIndex(sql => sql.includes('FOR UPDATE OF dc'));
        expect(farmerLock).toBeGreaterThan(-1);
        expect(caseLock).toBeGreaterThan(farmerLock);
    });
});

describe('decision cases turned off', () => {
    it('answers 404 with a code clients can rely on, whatever the message says', async () => {
        delete process.env.DECISION_CASES_ENABLED;
        const response = await request(app).get(`/decision-cases/farmers/${FARMER}`);
        expect(response.status).toBe(404);
        expect(response.body.code).toBe('DECISION_CASES_DISABLED');
    });
});
