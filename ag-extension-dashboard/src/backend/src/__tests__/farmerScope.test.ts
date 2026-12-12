jest.mock('@/services/access/principalRegion', () => ({ resolvePrincipalRegion: jest.fn(async () => 'Rift Valley') }));
jest.mock('@/services/databaseService', () => ({ query: jest.fn(async () => ({ rows: [{ id: 'f1' }] })) }));

import { farmerScopeSql, rowsOfVisibleFarmersSql, visibleFarmerIds } from '@/services/access/farmerScope';

/** A real account's farmers: not demo records, and not linked to a demo account or officer. */
const real = (a: string) =>
    `COALESCE(${a}.is_demo, false) = false AND NOT EXISTS (SELECT 1 FROM users demo_u WHERE demo_u.id IN (${a}.user_id, ${a}.assigned_officer_id) AND demo_u.is_demo = true)`;
/** The organisation of the account in `param`. */
const organisation = (a: string, param: string) =>
    `${a}.tenant_id = (SELECT org_u.tenant_id FROM users org_u WHERE org_u.id = ${param} AND org_u.is_active = true)`;

describe('one rule for whose farmers a person sees', () => {
    it('gives an administrator everyone (real records only, by the Farmers list\'s demo rule)', async () => {
        expect(await farmerScopeSql({ userId: 'a', role: 'admin' })).toEqual({ sql: real('f'), params: [] });
        expect(await visibleFarmerIds({ userId: 'a', role: 'admin' })).toBeNull();
    });

    it('gives a manager their region, within their own organisation', async () => {
        expect(await farmerScopeSql({ userId: 'm', role: 'regional_manager' })).toEqual({
            sql: `${real('f')} AND f.region = $1 AND ${organisation('f', '$2')}`,
            params: ['Rift Valley', 'm'],
        });
    });

    it('gives an officer their assigned farmers in their own organisation, numbering parameters after the caller’s', async () => {
        expect(await farmerScopeSql({ userId: 'o', role: 'extension_officer' }, 'x', 3)).toEqual({
            sql: `${real('x')} AND x.assigned_officer_id = $3 AND ${organisation('x', '$3')}`,
            params: ['o'],
        });
    });

    it('gives a farmer only themselves, and anyone else no one', async () => {
        const farmer = await farmerScopeSql({ userId: 'u', role: 'farmer' });
        expect(farmer.sql).toContain('f.user_id = $1');
        expect(farmer.sql).not.toContain('tenant_id');
        expect((await farmerScopeSql({ userId: 'u', role: 'guest' })).sql).toContain('FALSE');
    });

    it('keeps demo sessions on demo records, which belong to no organisation', async () => {
        expect((await farmerScopeSql({ userId: 'd', role: 'admin', isDemo: true })).sql).toBe('COALESCE(f.is_demo, false) = true');
        expect((await farmerScopeSql({ userId: 'd', role: 'extension_officer', isDemo: true })).sql)
            .toBe('COALESCE(f.is_demo, false) = true AND f.assigned_officer_id = $1');
        expect(await farmerScopeSql({ userId: 'd', role: 'regional_manager', isDemo: true }))
            .toEqual({ sql: 'COALESCE(f.is_demo, false) = true AND f.region = $1', params: ['Rift Valley'] });
    });

    it.each([
        ['admin', false], ['admin', true],
        ['regional_manager', false], ['regional_manager', true],
        ['extension_officer', false], ['extension_officer', true],
        ['farmer', false], ['farmer', true],
    ])('binds exactly the parameters its SQL uses, for a %s (demo session: %s)', async (role, isDemo) => {
        // Postgres refuses a query that binds a parameter its SQL never uses.
        const scope = await farmerScopeSql({ userId: 'u', role, isDemo }, 'f', 3);
        const used = new Set([...scope.sql.matchAll(/\$(\d+)/g)].map(match => Number(match[1])));
        expect([...used].sort((a, b) => a - b)).toEqual(scope.params.map((_, index) => index + 3));
    });

    it('applies to rows that point at a farmer', async () => {
        const scope = await rowsOfVisibleFarmersSql({ userId: 'o', role: 'extension_officer' }, 'v.farmer_id', 2);
        expect(scope.sql).toBe(
            `EXISTS (SELECT 1 FROM farmers scope_f WHERE scope_f.id = v.farmer_id AND ${real('scope_f')} AND scope_f.assigned_officer_id = $2 AND ${organisation('scope_f', '$2')})`,
        );
    });
});
