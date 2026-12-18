import { query } from '@/services/databaseService';
import { getPrincipalTenantId } from '@/services/dataGovernanceService';

jest.mock('@/services/databaseService', () => ({
    getPool: jest.fn(() => ({})),
    query: jest.fn(async (sql: string) => {
        if (String(sql).includes('SELECT region FROM users')) return { rows: [{ region: 'Northern Region (Mzuzu)' }] };
        if (String(sql).includes('FROM alerts')) return { rows: [{ id: 'alert-1', title: 'Heavy rain forecast', type: 'weather', location: 'Rift Valley', severity: 'high' }] };
        return { rows: [] };
    }),
}));
jest.mock('@/services/dataGovernanceService', () => ({ getPrincipalTenantId: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

import { getMapData } from '@/services/mapService';

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';

const alertsQuery = () => jest.mocked(query).mock.calls.map(([sql, params]) => ({ sql: String(sql).replace(/\s+/g, ' '), params }))
    .find(call => call.sql.includes('FROM alerts'));

describe('the map shows only the alerts its viewer may see', () => {
    beforeEach(() => {
        jest.mocked(query).mockClear();
        jest.mocked(getPrincipalTenantId).mockResolvedValue(ORG);
    });

    it('shows a regional manager their organisation\'s broadcasts and the alerts about farmers in their region, in force', async () => {
        const features = await getMapData({ userId: 'rm-mzuzu', role: 'regional_manager' });
        const call = alertsQuery();
        expect(call?.sql).toContain('WHERE is_active = true AND (expires_at IS NULL OR expires_at > NOW()) AND ((COALESCE(cardinality(affected_farmers), 0) = 0 AND tenant_id = $1)');
        expect(call?.sql).toContain('scope_f.region = $2');
        expect(call?.params).toEqual([ORG, 'Northern Region (Mzuzu)', 'rm-mzuzu']);
        expect(features.some(feature => feature.type === 'alert')).toBe(true);
    });

    it('shows staff with no organisation on record no alerts at all', async () => {
        jest.mocked(getPrincipalTenantId).mockResolvedValue(null);
        const features = await getMapData({ userId: 'officer-orphan', role: 'extension_officer' });
        expect(alertsQuery()).toBeUndefined();
        expect(features.some(feature => feature.type === 'alert')).toBe(false);
    });
});
