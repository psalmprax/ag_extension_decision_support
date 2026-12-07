jest.mock('@/services/databaseService', () => ({ query: jest.fn().mockResolvedValue({ rows: [] }) }));
jest.mock('@/services/knowledge/userContext', () => ({ resolveUserContext: jest.fn().mockResolvedValue({ crop: undefined }) }));
jest.mock('@/services/dataGovernanceService', () => ({ getPrincipalTenantId: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { loadAdvisoryContext } from '@/services/chat/advisoryAnswer';
import { getPrincipalTenantId } from '@/services/dataGovernanceService';

describe('the context an advisory answer is grounded in', () => {
    it('carries the asker\'s organisation, so partner recordings answer only where it holds the grant', async () => {
        jest.mocked(getPrincipalTenantId).mockResolvedValueOnce('tenant-1');
        const context = await loadAdvisoryContext('user-1', 'My maize leaves are yellow.');
        expect(getPrincipalTenantId).toHaveBeenCalledWith('user-1');
        expect(context.tenantId).toBe('tenant-1');
    });

    it('has no organisation when it cannot be read, so no partner recording grounds the answer', async () => {
        jest.mocked(getPrincipalTenantId).mockRejectedValueOnce(new Error('database unavailable'));
        const context = await loadAdvisoryContext('user-1', 'My maize leaves are yellow.');
        expect(context.tenantId).toBeNull();
    });
});
