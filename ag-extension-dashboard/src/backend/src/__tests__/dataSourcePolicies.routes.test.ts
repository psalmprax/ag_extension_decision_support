import express from 'express';
import request from 'supertest';
import router from '@/routes/dataSourcePolicies';
import { withTransaction } from '@/services/databaseService';
import { assessSourceUseWithRegistry, latestRegisteredSourcePolicies, type RegisteredPolicyRow } from '@/services/dataSourceRegistryService';
import { SOURCE_POLICIES } from '@/services/agroDecisionIntelligence';

const mockQuery = jest.fn();
const mockIsSystemAdmin = jest.fn().mockResolvedValue(true);
jest.mock('@/services/systemAdminService', () => ({ isSystemAdminUser: (...args: unknown[]) => mockIsSystemAdmin(...args) }));
jest.mock('@/middleware/authorize', () => ({
    authorize: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        req.user = { userId: 'admin-1', email: 'admin@example.test', role: 'admin', isDemo: false };
        next();
    },
}));
jest.mock('@/services/databaseService', () => ({ withTransaction: jest.fn() }));
jest.mock('@/services/audit/auditChain', () => ({ appendChainedAuditEntry: jest.fn() }));
jest.mock('@/services/dataSourceRegistryService', () => ({
    listRegisteredSourcePolicies: jest.fn(),
    latestRegisteredSourcePolicies: jest.fn(),
    assessSourceUseWithRegistry: jest.fn(),
    SOURCE_USES: ['commercial_service', 'advisory_context', 'local_farm_decision', 'model_training', 'persistent_storage', 'redistribution'],
}));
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

    it('does not allow a tenant administrator to change globally shared source rights', async () => {
        mockIsSystemAdmin.mockResolvedValueOnce(false);
        await request(app).post('/data-source-policies/policies').send({}).expect(403);
        mockIsSystemAdmin.mockResolvedValueOnce(false);
        await request(app).post('/data-source-policies/policies/chirps/revoke').expect(403);
        expect(mockWithTransaction).not.toHaveBeenCalled();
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

describe('the data sources overview', () => {
    const faostatRow: RegisteredPolicyRow = {
        source_id: 'faostat', source_name: 'FAOSTAT', product_version: 'Producer prices 2026', licence: 'CC BY 4.0',
        licence_url: 'https://www.fao.org/contact-us/terms/db-terms-of-use/en/', source_url: 'https://www.fao.org/faostat/en/#data/PP',
        publisher_permission_reference: 'https://example.org/permission/1', rights_verified: true,
        permitted_uses: ['commercial_service'], attribution: 'FAOSTAT', restrictions: [], maximum_decision_scale: 'national',
        review_notes: 'Permission letter checked for this product.', reviewed_by: 'admin-1',
        reviewed_at: '2026-12-01T10:00:00.000Z', expires_at: null, status: 'revoked',
    };
    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(latestRegisteredSourcePolicies).mockResolvedValue([
            { ...faostatRow, status: 'revoked', reviewed_at: '2026-12-02T10:00:00.000Z', product_version: 'Producer prices 2026 v2', versions: 2 },
            { ...faostatRow, source_id: 'kalro-guides', source_name: 'KALRO crop guides', status: 'active', versions: 1 },
        ]);
        jest.mocked(assessSourceUseWithRegistry).mockImplementation(async (sourceId, use) => ({
            sourceId, use, allowed: sourceId === 'chirps3' && use === 'advisory_context', policy: null,
            reason: sourceId === 'chirps3' && use === 'advisory_context' ? 'Permitted.' : 'Not permitted.', attribution: null,
        }));
    });

    it('lists every catalogue source and any recorded only by an administrator, with the decision each use gets now', async () => {
        const res = await request(app).get('/data-source-policies/sources').expect(200);
        const data = res.body.data as Array<{ id: string; uses: Array<{ use: string; allowed: boolean; reason: string }>; latest: { productVersion: string; status: string } | null; versions: number }>;
        expect(data.map(source => source.id)).toEqual([...SOURCE_POLICIES.map(policy => policy.id), 'kalro-guides']);
        const chirps = data.find(source => source.id === 'chirps3')!;
        expect(chirps.uses).toHaveLength(6);
        expect(chirps.uses.find(use => use.use === 'advisory_context')).toEqual({ use: 'advisory_context', allowed: true, reason: 'Permitted.' });
        expect(chirps.latest).toBeNull();
        const faostat = data.find(source => source.id === 'faostat')!;
        expect(faostat.versions).toBe(2);
        expect(faostat.uses.every(use => !use.allowed)).toBe(true);
        expect(faostat.latest).toMatchObject({ productVersion: 'Producer prices 2026 v2', status: 'revoked' });
        expect(jest.mocked(assessSourceUseWithRegistry)).toHaveBeenCalledWith('kalro-guides', 'commercial_service', undefined);
        // A decision for one farm is checked as the features would ask it: at farm scale.
        expect(jest.mocked(assessSourceUseWithRegistry)).toHaveBeenCalledWith('chirps3', 'local_farm_decision', 'farm');
        expect(data.find(source => source.id === 'kalro-guides')!.versions).toBe(1);
    });
});
