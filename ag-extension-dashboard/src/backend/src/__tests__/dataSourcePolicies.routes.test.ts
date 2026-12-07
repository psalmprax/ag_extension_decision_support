import express from 'express';
import request from 'supertest';
import router from '@/routes/dataSourcePolicies';
import { withTransaction } from '@/services/databaseService';

const mockQuery = jest.fn();
jest.mock('@/middleware/authorize', () => ({
    authorize: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        req.user = { userId: 'admin-1', email: 'admin@example.test', role: 'admin', isDemo: false };
        next();
    },
}));
jest.mock('@/services/databaseService', () => ({ withTransaction: jest.fn() }));
jest.mock('@/services/audit/auditChain', () => ({ appendChainedAuditEntry: jest.fn() }));
jest.mock('@/services/dataSourceRegistryService', () => ({ listRegisteredSourcePolicies: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));

const mockWithTransaction = jest.mocked(withTransaction);
const app = express();
app.use(express.json());
app.use('/data-source-policies', router);

describe('data-source policy aliases', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockWithTransaction.mockImplementation((async callback =>
            callback({ query: mockQuery } as never)) as typeof withTransaction);
        mockQuery.mockImplementation(async (sql: string) => ({
            rows: sql.includes('INSERT INTO data_source_policies') || sql.includes('UPDATE data_source_policies')
                ? [{ id: 'policy-1', source_id: 'chirps3' }]
                : [],
            rowCount: 1,
        }));
    });

    it('stores a recognized alias under its canonical source id', async () => {
        await request(app).post('/data-source-policies/policies').send({
            sourceId: 'chirps', sourceName: 'CHIRPS', productVersion: '3',
            licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
            sourceUrl: 'https://chc.ucsb.edu/data/chirps3',
            publisherPermissionReference: 'https://chc.ucsb.edu/data/chirps3',
            rightsVerified: true, permittedUses: ['advisory_context'], attribution: 'CHIRPS3',
            restrictions: [], maximumDecisionScale: 'regional', reviewNotes: 'Reviewed for this product and use.',
        }).expect(201);

        expect(mockQuery.mock.calls[0]?.[1]).toEqual(['chirps3']);
        expect(mockQuery.mock.calls[1]?.[1]).toEqual(['chirps3']);
        expect(mockQuery.mock.calls[2]?.[1]?.[0]).toBe('chirps3');
    });

    it('revokes an alias against the same canonical source id used at runtime', async () => {
        await request(app).post('/data-source-policies/policies/chirps/revoke').expect(200);

        expect(mockQuery.mock.calls[0]?.[1]).toEqual(['chirps3']);
        expect(mockQuery.mock.calls[1]?.[1]).toEqual(['chirps3']);
    });
});
