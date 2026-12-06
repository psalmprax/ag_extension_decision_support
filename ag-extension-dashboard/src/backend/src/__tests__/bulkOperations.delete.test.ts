/**
 * Bulk deletes must report what really happened. The fake transaction below
 * behaves like Postgres: work inside it is only kept if the callback resolves.
 */
const committed: string[] = [];
// (Postgres semantics are modelled in the fake $transaction below.)

const imported: Array<{ firstName: string; tenantId: unknown }> = [];
/** The importing account's organisation. */
const mockImporter: { tenantId: string | null } = { tenantId: 'tenant-of-importer' };

jest.mock('../services/prismaService', () => ({
    getPrisma: () => ({
        user: { findUnique: async () => ({ tenantId: mockImporter.tenantId }) },
        $transaction: async (fn: (tx: unknown) => Promise<void>) => {
            const pending: string[] = [];
            let aborted = false;
            const tx = {
                farmer: {
                    delete: async ({ where }: { where: { id: string } }) => {
                        // Postgres: after any error the transaction accepts no more statements.
                        if (aborted) throw new Error('current transaction is aborted, commands ignored until end of transaction block');
                        if (where.id.startsWith('blocked')) {
                            aborted = true;
                            throw new Error('violates foreign key constraint');
                        }
                        pending.push(where.id);
                    },
                    create: async ({ data }: { data: { firstName: string; phone?: string; tenantId?: unknown } }) => {
                        if (aborted) throw new Error('current transaction is aborted, commands ignored until end of transaction block');
                        if (data.phone === '+254700000002') {
                            aborted = true;
                            throw new Error('duplicate key value violates unique constraint "farmers_phone_key"');
                        }
                        pending.push(data.firstName);
                        imported.push({ firstName: data.firstName, tenantId: data.tenantId });
                    },
                },
            };
            await fn(tx); // a rejected callback rolls everything back
            if (!aborted) committed.push(...pending); // COMMIT of an aborted transaction is a ROLLBACK
        },
    }),
}));
jest.mock('../services/databaseService', () => ({ query: jest.fn() }));
jest.mock('../services/country/countryContext', () => ({ farmerCountryFor: async (country?: string) => country || 'Kenya' }));
jest.mock('../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { bulkOperationsService } from '../services/bulkOperationsService';

describe('bulkDeleteFarmers', () => {
    beforeEach(() => committed.splice(0));

    it('counts exactly the farmers that were deleted when one in the batch fails', async () => {
        const result = await bulkOperationsService.bulkDeleteFarmers({ ids: ['f1', 'blocked-2', 'f3'] }, 'admin-1', 'admin');
        // Previously: one shared transaction, reported "2 processed", committed nothing.
        expect(committed).toEqual(['f1', 'f3']);
        expect(result).toMatchObject({ success: false, processed: 2, failed: 1 });
        expect(result.errors[0]).toContain('blocked-2');
    });

    it('reports success when every farmer was deleted', async () => {
        const result = await bulkOperationsService.bulkDeleteFarmers({ ids: ['f1', 'f2'] }, 'admin-1', 'admin');
        expect(committed).toEqual(['f1', 'f2']);
        expect(result).toMatchObject({ success: true, processed: 2, failed: 0, errors: [] });
    });
});

describe('importFarmersFromCSV', () => {
    beforeEach(() => committed.splice(0));

    it('keeps the rows before and after one the database refuses', async () => {
        const csv = ['First Name,Last Name,Phone', 'Wanjiru,Kamau,0700000001', 'Otieno,Ouma,0700000002', 'Achieng,Odhiambo,0700000003'].join('\n');
        const result = await bulkOperationsService.importFarmersFromCSV(csv, 'admin-1', 'admin');
        // Previously one transaction per ten rows: the duplicate aborted it and nothing was kept.
        expect(committed).toEqual(['Wanjiru', 'Achieng']);
        expect(result).toMatchObject({ imported: 2, skipped: 1 });
        expect(result.errors[0]).toMatch(/^Row 3: duplicate key/);
    });

    it('gives every imported farmer the importer’s organisation, so the importer’s own list shows them', async () => {
        imported.splice(0);
        await bulkOperationsService.importFarmersFromCSV(['First Name,Last Name', 'Wanjiru,Kamau'].join('\n'), 'manager-1', 'admin');
        expect(imported).toEqual([{ firstName: 'Wanjiru', tenantId: 'tenant-of-importer' }]);
    });

    it('refuses a row whose farm position is out of range or half given, and keeps the others', async () => {
        imported.splice(0);
        const csv = ['First Name,Last Name,Latitude,Longitude', 'Wanjiru,Kamau,-0.2833,36.0667', 'Otieno,Ouma,95,36', 'Achieng,Odhiambo,-0.5,'].join('\n');
        const result = await bulkOperationsService.importFarmersFromCSV(csv, 'admin-1', 'admin');
        expect(imported.map(row => row.firstName)).toEqual(['Wanjiru']);
        expect(result.errors).toEqual([
            expect.stringMatching(/^Row 3: Latitude must be from -90 to 90/),
            expect.stringMatching(/^Row 4: Latitude must be from -90 to 90/),
        ]);
    });

    it('refuses a manager with no organisation before writing a row, since no one else could see the farmers', async () => {
        imported.splice(0);
        mockImporter.tenantId = null;
        try {
            await expect(bulkOperationsService.importFarmersFromCSV(['First Name,Last Name', 'Wanjiru,Kamau'].join('\n'), 'manager-1', 'regional_manager'))
                .rejects.toThrow('Tenant membership required');
            expect(imported).toEqual([]);
            // An administrator still may.
            await bulkOperationsService.importFarmersFromCSV(['First Name,Last Name', 'Otieno,Ouma'].join('\n'), 'admin-1', 'admin');
            expect(imported).toEqual([{ firstName: 'Otieno', tenantId: null }]);
        } finally {
            mockImporter.tenantId = 'tenant-of-importer';
        }
    });
});
