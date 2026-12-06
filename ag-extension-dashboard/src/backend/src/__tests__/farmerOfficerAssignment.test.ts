import { resolveCreationOfficer } from '../services/farmerOfficerAssignment';

type Row = { id: string; role: string; region: string | null; isActive: boolean | null; isDemo: boolean; tenantId?: string | null };

const OFFICER_ID = '22222222-2222-4222-8222-222222222222';

function prismaWith(users: Row[]) {
    const findUnique = jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(users.find(u => u.id === where.id) ?? null));
    return { user: { findUnique } } as unknown as Parameters<typeof resolveCreationOfficer>[0];
}

const manager: Row = { id: 'rm-1', role: 'regional_manager', region: 'Rift Valley', isActive: true, isDemo: false, tenantId: 'org-a' };
const admin: Row = { id: 'admin-1', role: 'admin', region: null, isActive: true, isDemo: false, tenantId: 'org-admin' };
const officer = (over: Partial<Row> = {}): Row => ({
    id: OFFICER_ID, role: 'extension_officer', region: 'Rift Valley', isActive: true, isDemo: false, tenantId: 'org-a', ...over,
});

describe('resolveCreationOfficer', () => {
    const fieldOfficer: Row = { id: 'off-1', role: 'extension_officer', region: 'Rift Valley', isActive: true, isDemo: false, tenantId: 'org-a' };

    it('assigns an extension officer\'s farmer to that officer, ignoring any requested officer', async () => {
        const result = await resolveCreationOfficer(prismaWith([fieldOfficer]), { userId: 'off-1', role: 'extension_officer' }, OFFICER_ID, 'Rift Valley');
        expect(result).toEqual({ ok: true, officerId: 'off-1', tenantId: 'org-a' });
    });

    it('refuses an extension officer registering a farmer outside their region', async () => {
        const result = await resolveCreationOfficer(prismaWith([fieldOfficer]), { userId: 'off-1', role: 'extension_officer' }, undefined, 'Coast');
        expect(result).toMatchObject({ ok: false, status: 403, code: 'FARMER_OUTSIDE_OFFICER_REGION' });
    });

    it('does not limit an officer who has no region on file', async () => {
        const result = await resolveCreationOfficer(prismaWith([{ ...fieldOfficer, region: null }]), { userId: 'off-1', role: 'extension_officer' }, undefined, 'Coast');
        expect(result).toEqual({ ok: true, officerId: 'off-1', tenantId: 'org-a' });
    });

    it('leaves the farmer unassigned, in the admin\'s organisation, when an admin names no officer', async () => {
        const result = await resolveCreationOfficer(prismaWith([admin]), { userId: 'admin-1', role: 'admin' }, undefined, 'Central');
        expect(result).toEqual({ ok: true, officerId: null, tenantId: 'org-admin' });
    });

    it('lets an admin assign an active officer in any region, and the farmer joins the officer\'s organisation', async () => {
        const result = await resolveCreationOfficer(prismaWith([admin, officer({ region: 'Coast', tenantId: 'org-b' })]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Central');
        expect(result).toEqual({ ok: true, officerId: OFFICER_ID, tenantId: 'org-b' });
    });

    it('refuses an officer who belongs to no organisation, who could never see the farmer', async () => {
        const result = await resolveCreationOfficer(prismaWith([admin, officer({ tenantId: null })]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Rift Valley');
        expect(result).toMatchObject({ ok: false, status: 400, code: 'OFFICER_WITHOUT_ORGANISATION' });
    });

    it('refuses moving an existing farmer to an officer of another organisation, even for an admin', async () => {
        const result = await resolveCreationOfficer(prismaWith([admin, officer({ tenantId: 'org-b' })]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Rift Valley', { farmerTenantId: 'org-a' });
        expect(result).toMatchObject({ ok: false, status: 403, code: 'OFFICER_OUTSIDE_ORGANISATION' });
    });

    describe('the live checks\' fixture organisation, whose farmers each reset deletes', () => {
        const FIXTURES = 'e0000000-0000-4000-8000-000000000001';
        const fixtureOfficer = officer({ tenantId: FIXTURES });

        it('refuses a real administrator putting a new farmer with a test officer', async () => {
            const result = await resolveCreationOfficer(prismaWith([admin, fixtureOfficer]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Rift Valley');
            expect(result).toMatchObject({ ok: false, status: 403, code: 'OFFICER_IN_TEST_ORGANISATION' });
        });

        it('refuses handing a real farmer with no organisation to a test officer', async () => {
            const result = await resolveCreationOfficer(prismaWith([admin, fixtureOfficer]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Rift Valley', { farmerTenantId: null });
            expect(result).toMatchObject({ ok: false, code: 'OFFICER_IN_TEST_ORGANISATION' });
        });

        it('refuses even an account in the test organisation pulling an existing real farmer into it', async () => {
            const fixtureAdmin = { ...admin, tenantId: FIXTURES };
            const result = await resolveCreationOfficer(prismaWith([fixtureAdmin, fixtureOfficer]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Rift Valley', { farmerTenantId: null });
            expect(result).toMatchObject({ ok: false, code: 'OFFICER_IN_TEST_ORGANISATION' });
        });

        it('lets the live checks\' own administrator, and fixture farmers, use test officers', async () => {
            const fixtureAdmin = { ...admin, tenantId: FIXTURES };
            expect(await resolveCreationOfficer(prismaWith([fixtureAdmin, fixtureOfficer]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Rift Valley'))
                .toEqual({ ok: true, officerId: OFFICER_ID, tenantId: FIXTURES });
            expect(await resolveCreationOfficer(prismaWith([admin, fixtureOfficer]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Rift Valley', { farmerTenantId: FIXTURES }))
                .toEqual({ ok: true, officerId: OFFICER_ID, tenantId: FIXTURES });
        });
    });

    it('gives a farmer with no organisation their new officer\'s', async () => {
        const result = await resolveCreationOfficer(prismaWith([admin, officer({ tenantId: 'org-b' })]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Rift Valley', { farmerTenantId: null });
        expect(result).toEqual({ ok: true, officerId: OFFICER_ID, tenantId: 'org-b' });
    });

    it.each([
        ['a non-officer', { role: 'regional_manager' }],
        ['a deactivated officer', { isActive: false }],
        ['a demo officer', { isDemo: true }],
    ])('refuses %s', async (_label, over) => {
        const result = await resolveCreationOfficer(prismaWith([officer(over)]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Central');
        expect(result).toMatchObject({ ok: false, status: 400, code: 'OFFICER_NOT_ASSIGNABLE' });
    });

    it('refuses an unknown officer id', async () => {
        const result = await resolveCreationOfficer(prismaWith([]), { userId: 'admin-1', role: 'admin' }, OFFICER_ID, 'Central');
        expect(result).toMatchObject({ ok: false, code: 'OFFICER_NOT_ASSIGNABLE' });
    });

    it('lets a regional manager assign an officer from their own region', async () => {
        const result = await resolveCreationOfficer(prismaWith([manager, officer()]), { userId: 'rm-1', role: 'regional_manager' }, OFFICER_ID, 'Rift Valley');
        expect(result).toEqual({ ok: true, officerId: OFFICER_ID, tenantId: 'org-a' });
    });

    it('refuses a regional manager assigning an officer of another organisation with a region of the same name', async () => {
        const result = await resolveCreationOfficer(prismaWith([manager, officer({ tenantId: 'org-b' })]), { userId: 'rm-1', role: 'regional_manager' }, OFFICER_ID, 'Rift Valley');
        expect(result).toMatchObject({ ok: false, status: 403, code: 'OFFICER_OUTSIDE_ORGANISATION' });
    });

    it('refuses a regional manager assigning an officer from another region', async () => {
        const result = await resolveCreationOfficer(prismaWith([manager, officer({ region: 'Coast' })]), { userId: 'rm-1', role: 'regional_manager' }, OFFICER_ID, 'Rift Valley');
        expect(result).toMatchObject({ ok: false, status: 403, code: 'OFFICER_OUTSIDE_MANAGER_REGION' });
    });

    it('refuses a regional manager registering a farmer outside their region', async () => {
        const result = await resolveCreationOfficer(prismaWith([manager, officer()]), { userId: 'rm-1', role: 'regional_manager' }, OFFICER_ID, 'Coast');
        expect(result).toMatchObject({ ok: false, status: 403, code: 'FARMER_OUTSIDE_MANAGER_REGION' });
    });

    it('refuses a regional manager with no region on file', async () => {
        const result = await resolveCreationOfficer(prismaWith([{ ...manager, region: null }]), { userId: 'rm-1', role: 'regional_manager' }, undefined, 'Rift Valley');
        expect(result).toMatchObject({ ok: false, code: 'FARMER_OUTSIDE_MANAGER_REGION' });
    });

    it('lets a regional manager leave the farmer unassigned in their own region', async () => {
        const result = await resolveCreationOfficer(prismaWith([manager]), { userId: 'rm-1', role: 'regional_manager' }, '', 'Rift Valley');
        expect(result).toEqual({ ok: true, officerId: null, tenantId: 'org-a' });
    });
});
