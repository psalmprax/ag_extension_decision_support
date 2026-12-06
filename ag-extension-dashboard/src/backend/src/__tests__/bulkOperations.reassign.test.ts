/**
 * Moving farmers to another officer in bulk (when an officer leaves) follows the same rule as
 * the first assignment: only a manager or an administrator, only to an active, real officer,
 * and a manager only to an officer of their own region. Nothing else may be set in bulk except
 * the fields the bulk update form offers. A farmer stays in their officer's organisation: a region
 * name is not unique to one organisation.
 */
type Account = { id: string; role: string; region: string | null; isActive: boolean; isDemo: boolean; tenantId: string | null };
const users: Record<string, Account> = {
    'admin-1': { id: 'admin-1', role: 'admin', region: null, isActive: true, isDemo: false, tenantId: 't1' },
    'manager-nakuru': { id: 'manager-nakuru', role: 'regional_manager', region: 'Rift Valley', isActive: true, isDemo: false, tenantId: 't1' },
    'officer-nakuru': { id: 'officer-nakuru', role: 'extension_officer', region: 'Rift Valley', isActive: true, isDemo: false, tenantId: 't1' },
    'officer-left': { id: 'officer-left', role: 'extension_officer', region: 'Rift Valley', isActive: false, isDemo: false, tenantId: 't1' },
    'officer-gone': { id: 'officer-gone', role: 'extension_officer', region: 'Rift Valley', isActive: false, isDemo: false, tenantId: 't1' },
    'officer-mzuzu': { id: 'officer-mzuzu', role: 'extension_officer', region: 'Northern Region (Mzuzu)', isActive: true, isDemo: false, tenantId: 't1' },
    // Another organisation, whose region has the same name.
    'manager-other-org': { id: 'manager-other-org', role: 'regional_manager', region: 'Rift Valley', isActive: true, isDemo: false, tenantId: 't2' },
    'officer-other-org': { id: 'officer-other-org', role: 'extension_officer', region: 'Rift Valley', isActive: true, isDemo: false, tenantId: 't2' },
};
/** f1 is organisation t1's; f-legacy predates organisations and has none. */
const farmerTenant = (id: string) => (id === 'f-legacy' ? null : 't1');
/** The organisation a farmer is in by the time the update is written, when another change moved them meanwhile. */
const movedMeanwhile: Record<string, string> = {};
/** The officer a farmer has by the time the update is written, when another change reassigned them meanwhile. */
const reassignedMeanwhile: Record<string, string> = {};
const updated: Array<{ id: string; data: Record<string, unknown> }> = [];
const history: Array<Record<string, unknown>> = [];
const deleted: string[] = [];

jest.mock('../services/prismaService', () => ({
    getPrisma: () => ({
        $transaction: async (fn: (tx: unknown) => Promise<void>) => {
            const pendingUpdates: typeof updated = [];
            const pendingHistory: typeof history = [];
            const pendingDeletes: string[] = [];
            const tx = {
                user: { findUnique: async ({ where }: { where: { id: string } }) => users[where.id] ?? null },
                farmer: {
                    findUnique: async ({ where }: { where: { id: string } }) => ({
                        id: where.id, assignedOfficerId: 'officer-left', userId: null, region: 'Rift Valley', tenantId: farmerTenant(where.id),
                    }),
                    // Like Postgres: only rows that still match the condition are written.
                    updateMany: async ({ where, data }: { where: { id: string; tenantId?: string | null; assignedOfficerId?: string | null }; data: Record<string, unknown> }) => {
                        const current = movedMeanwhile[where.id] ?? farmerTenant(where.id);
                        const officer = reassignedMeanwhile[where.id] ?? 'officer-left';
                        // A condition left out matches any value, as in Prisma.
                        if ('tenantId' in where && current !== where.tenantId) return { count: 0 };
                        if ('assignedOfficerId' in where && officer !== where.assignedOfficerId) return { count: 0 };
                        pendingUpdates.push({ id: where.id, data });
                        return { count: 1 };
                    },
                    delete: async ({ where }: { where: { id: string } }) => { pendingDeletes.push(where.id); },
                },
                farmerAssignmentHistory: { create: async ({ data }: { data: Record<string, unknown> }) => { pendingHistory.push(data); } },
            };
            await fn(tx);
            updated.push(...pendingUpdates);
            history.push(...pendingHistory);
            deleted.push(...pendingDeletes);
        },
    }),
}));
jest.mock('../services/databaseService', () => ({ query: jest.fn() }));
jest.mock('../services/country/countryContext', () => ({ farmerCountryFor: async (country?: string) => country || 'Kenya' }));
jest.mock('../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { bulkOperationsService } from '../services/bulkOperationsService';

describe('bulkUpdateFarmers: moving farmers to another officer', () => {
    beforeEach(() => {
        updated.splice(0);
        history.splice(0);
        deleted.splice(0);
    });

    it('lets a manager hand a farmer to an active officer of their region, and records it', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { assignedOfficerId: 'officer-nakuru' } }, 'manager-nakuru', 'regional_manager');
        expect(result).toMatchObject({ success: true, processed: 1 });
        expect(updated[0]!.data).toMatchObject({ assignedOfficerId: 'officer-nakuru' });
        expect(history[0]).toMatchObject({ farmerId: 'f1', officerId: 'officer-nakuru', reassignedBy: 'manager-nakuru' });
    });

    it.each([
        ['an officer of another region', 'officer-mzuzu', 'own region'],
        ['an officer of another organisation, in a region of the same name', 'officer-other-org', 'another organisation'],
        ['an officer whose account was switched off', 'officer-gone', 'not available'],
        ['someone who is not an officer', 'manager-nakuru', 'not available'],
    ])('refuses a manager handing a farmer to %s', async (_who, officerId, message) => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { assignedOfficerId: officerId } }, 'manager-nakuru', 'regional_manager');
        expect(result).toMatchObject({ success: false, failed: 1 });
        expect(result.errors[0]).toContain(message);
        expect(updated).toHaveLength(0);
        expect(history).toHaveLength(0);
    });

    it('refuses an administrator moving a farmer to an officer of another organisation', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { assignedOfficerId: 'officer-other-org' } }, 'admin-1', 'admin');
        expect(result.errors[0]).toContain('another organisation');
        expect(updated).toHaveLength(0);
    });

    it('lets an administrator move a farmer to another organisation and an officer there in one update', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { tenantId: 't2', assignedOfficerId: 'officer-other-org' } }, 'admin-1', 'admin');
        expect(result).toMatchObject({ success: true });
        expect(updated[0]!.data).toMatchObject({ tenantId: 't2', assignedOfficerId: 'officer-other-org' });
    });

    it('reports, rather than overwrites, a farmer moved to another organisation while the update ran', async () => {
        movedMeanwhile.f1 = 't2';
        try {
            const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { crops: ['maize'] } }, 'manager-nakuru', 'regional_manager');
            expect(result.errors[0]).toContain('changed or removed during this update');
            expect(updated).toHaveLength(0);
        } finally {
            delete movedMeanwhile.f1;
        }
    });

    it('reports, rather than overwrites, a farmer given another officer while the update ran', async () => {
        reassignedMeanwhile.f1 = 'officer-mzuzu';
        try {
            const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { assignedOfficerId: 'officer-nakuru' } }, 'manager-nakuru', 'regional_manager');
            expect(result.errors[0]).toContain('changed or removed during this update');
            expect(updated).toHaveLength(0);
            // The assignment history of the refused item is rolled back with it.
            expect(history).toHaveLength(0);
        } finally {
            delete reassignedMeanwhile.f1;
        }
    });

    it('refuses a farm position out of range set in bulk, as on a single farmer', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { locationLat: 95 } }, 'admin-1', 'admin');
        expect(result.errors[0]).toContain('locationLat must be a number from -90 to 90');
        expect(updated).toHaveLength(0);
    });

    it('refuses an organisation that is not an id', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { tenantId: 42 } }, 'admin-1', 'admin');
        expect(result.errors[0]).toContain('must be an organisation id');
        expect(updated).toHaveLength(0);
    });

    it('refuses an administrator moving a farmer to another organisation while keeping their officer there', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { tenantId: 't2' } }, 'admin-1', 'admin');
        expect(result.errors[0]).toContain('works for another organisation');
        expect(updated).toHaveLength(0);
    });

    it('refuses an administrator moving a real farmer straight into the test organisation, which each reset empties', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f-legacy'], updates: { tenantId: 'e0000000-0000-4000-8000-000000000001' } }, 'admin-1', 'admin');
        expect(result.errors[0]).toContain('test organisation');
        expect(updated).toHaveLength(0);
    });

    it('gives a farmer with no organisation their new officer\'s', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f-legacy'], updates: { assignedOfficerId: 'officer-other-org' } }, 'admin-1', 'admin');
        expect(result).toMatchObject({ success: true });
        expect(updated[0]!.data).toMatchObject({ tenantId: 't2', assignedOfficerId: 'officer-other-org' });
    });

    it('keeps a farmer\'s organisation when other fields change', async () => {
        await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { crops: ['maize'] } }, 'manager-nakuru', 'regional_manager');
        expect(updated[0]!.data).toMatchObject({ tenantId: 't1' });
    });

    it('refuses a manager of another organisation changing or deleting farmers in a region of the same name', async () => {
        const update = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { crops: ['maize'] } }, 'manager-other-org', 'regional_manager');
        const removal = await bulkOperationsService.bulkDeleteFarmers({ ids: ['f1'] }, 'manager-other-org', 'regional_manager');
        expect(update.errors[0]).toContain('Access denied');
        expect(removal.errors[0]).toContain('Access denied');
        expect(updated).toHaveLength(0);
        expect(deleted).toHaveLength(0);
    });

    it('lets a manager delete a farmer of their own region and organisation', async () => {
        const removal = await bulkOperationsService.bulkDeleteFarmers({ ids: ['f1'] }, 'manager-nakuru', 'regional_manager');
        expect(removal).toMatchObject({ success: true, processed: 1 });
        expect(deleted).toEqual(['f1']);
    });

    it('refuses an officer reassigning their own farmer', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { assignedOfficerId: 'officer-nakuru' } }, 'officer-left', 'extension_officer');
        expect(result.errors[0]).toContain('Only a regional manager or an administrator');
        expect(updated).toHaveLength(0);
    });

    it('refuses fields the bulk form does not offer, such as the tenant', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { tenantId: 'other-tenant', crops: ['maize'] } }, 'manager-nakuru', 'regional_manager');
        expect(result.errors[0]).toContain('cannot be changed in bulk: tenantId');
        expect(updated).toHaveLength(0);
    });

    it('still applies the form\'s own fields', async () => {
        const result = await bulkOperationsService.bulkUpdateFarmers({ ids: ['f1'], updates: { crops: ['maize', 'beans'], languagePreference: 'sw' } }, 'manager-nakuru', 'regional_manager');
        expect(result).toMatchObject({ success: true });
        expect(updated[0]!.data).toMatchObject({ crops: ['maize', 'beans'], languagePreference: 'sw' });
    });
});
