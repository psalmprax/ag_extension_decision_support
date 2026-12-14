import { query } from '@/services/databaseService';
import { resolveUserContext } from '@/services/knowledge/userContext';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn() } }));

const mockQuery = query as jest.Mock;
const account = {user_country:'Kenya',user_region:'Nakuru',tenant_id:'tenant-1',role:'farmer'};
const profile = {farmer_id:'profile-1',location:'Farm A',region:'Nakuru',location_lat:'-0.3',location_lng:'36.1',crops:['maize'],country:'Kenya'};

describe('knowledge retrieval account/profile snapshot', () => {
    beforeEach(() => mockQuery.mockReset());

    it('uses one authorized account snapshot for tenant and profile context', async () => {
        mockQuery.mockResolvedValueOnce({rows:[{...account,...profile}]});
        const context=await resolveUserContext('user-1','crop advice');
        expect(context).toMatchObject({crop:'maize',location:'Farm A',lat:-0.3,lng:36.1,retrievalScope:{tenantId:'tenant-1',role:'farmer',farmerId:'profile-1'}});
        expect(mockQuery).toHaveBeenCalledTimes(1);
        const [sql,params,options]=mockQuery.mock.calls[0];
        expect(sql).toContain('u.tenant_id=profile.tenant_id');
        expect(sql).toContain('profile.is_active IS TRUE');
        expect(sql).toContain('profile.is_demo IS NOT TRUE');
        expect(sql).toContain('u.is_active IS TRUE');
        expect(sql).toContain('u.is_demo IS NOT TRUE');
        expect(sql).toContain("u.role='farmer'");
        expect(params).toEqual(['user-1']);
        expect(options).toEqual({statementTimeoutMs:2000});
    });

    it('does not select a farmer or farm-specific context when multiple profiles are eligible', async () => {
        mockQuery.mockResolvedValueOnce({rows:[{...account,...profile},{...account,...profile,farmer_id:'profile-2',location:'Farm B'}]});
        const context=await resolveUserContext('user-1','crop advice');
        expect(context.retrievalScope).toEqual({tenantId:'tenant-1',role:'farmer',farmerId:null});
        expect(context.location).toBe('Nakuru');
        expect(context.lat).toBeUndefined();
        expect(context.crop).toBeUndefined();
    });

    it('does not claim account scope after lookup failure or absent account', async () => {
        mockQuery.mockRejectedValueOnce(new Error('synthetic unavailable'));
        expect((await resolveUserContext('user-1','maize')).retrievalScope).toBeUndefined();
        mockQuery.mockResolvedValueOnce({rows:[]});
        expect((await resolveUserContext('user-1','maize')).retrievalScope).toBeUndefined();
    });
});
