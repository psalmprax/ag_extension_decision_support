jest.mock('@/services/databaseService', () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) }));
jest.mock('@/services/knowledge/userContext', () => ({ resolveUserContext: jest.fn().mockResolvedValue({ crop: undefined }) }));
jest.mock('@/services/dataGovernanceService', () => ({ getPrincipalTenantId: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { loadAdvisoryContext } from '@/services/chat/advisoryAnswer';
import { getPrincipalTenantId } from '@/services/dataGovernanceService';

describe('the context an advisory answer is grounded in', () => {
    beforeEach(() => jest.clearAllMocks());

    it('carries the asker\'s organisation, so partner recordings answer only where it holds the grant', async () => {
        jest.mocked(getPrincipalTenantId).mockResolvedValueOnce('tenant-1');
        const context = await loadAdvisoryContext('user-1', 'My maize leaves are yellow.');
        expect(getPrincipalTenantId).toHaveBeenCalledWith('user-1');
        expect(context.tenantId).toBe('tenant-1');
    });

    it('uses the organisation the caller gives (an automatic answer is for the farmer), without looking one up', async () => {
        const context = await loadAdvisoryContext('officer-1', 'My maize leaves are yellow.', undefined, undefined, 'en', 'tenant-of-farmer');
        expect(context.tenantId).toBe('tenant-of-farmer');
        expect(getPrincipalTenantId).not.toHaveBeenCalled();
        expect((await loadAdvisoryContext('officer-1', 'My maize leaves are yellow.', undefined, undefined, 'en', null)).tenantId).toBeNull();
    });

    it('has no organisation when it cannot be read, so no partner recording grounds the answer', async () => {
        jest.mocked(getPrincipalTenantId).mockRejectedValueOnce(new Error('database unavailable'));
        const context = await loadAdvisoryContext('user-1', 'My maize leaves are yellow.');
        expect(context.tenantId).toBeNull();
    });
});
