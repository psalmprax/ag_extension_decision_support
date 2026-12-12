import { Client } from 'pg';
import { randomUUID } from 'node:crypto';

/**
 * Deleting visits and listing, opening, starting and sending to a farmer's conversation, run against a real migrated PostgreSQL
 * schema. Two organisations both have a "Rift Valley": a regional manager must reach only their
 * own organisation's records there. Before this was checked, a manager could delete any visit
 * anywhere and open any conversation in a region of the same name. Point
 * FARMER_SCOPE_TEST_DATABASE_URL at a disposable database; every row this test writes is removed.
 */
const databaseUrl = process.env.FARMER_SCOPE_TEST_DATABASE_URL;
const mockDb: { client: Client | null } = { client: null };

jest.mock('@/services/databaseService', () => ({
    query: (text: string, params?: unknown[]) => {
        if (!mockDb.client) throw new Error('no test database');
        return mockDb.client.query(text, params);
    },
}));
// The service takes a Prisma client when it is built; the paths tested here use SQL only.
jest.mock('@/services/prismaService', () => ({ getPrisma: () => ({}) }));

import { bulkOperationsService } from '@/services/bulkOperationsService';
import { assertConversationAccess, checkMessageAccess } from '@/services/messageAccessService';
import { farmerThreadScope, resolveRegionalManagerParticipants } from '@/routes/chatbot/conversations';
import { optedOutRecipients } from '@/services/notify/optedOutRecipients';

(databaseUrl ? describe : describe.skip)('no manager reaches another organisation through a region of the same name, on a real schema', () => {
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const id = {
        managerA: randomUUID(), managerB: randomUUID(), officerB: randomUUID(), admin: randomUUID(),
        farmB: randomUUID(), visitKept: randomUUID(), visitDeleted: randomUUID(), visitByAdmin: randomUUID(), conversation: randomUUID(),
        stoppedSpaced: randomUUID(), stoppedDashed: randomUUID(),
    };
    const farmers = [id.farmB, id.stoppedSpaced, id.stoppedDashed];
    const visits = [id.visitKept, id.visitDeleted, id.visitByAdmin];

    const visitExists = async (visitId: string) =>
        (await mockDb.client!.query('SELECT 1 FROM visits WHERE id = $1', [visitId])).rows.length === 1;

    beforeAll(async () => {
        mockDb.client = new Client({ connectionString: databaseUrl });
        await mockDb.client.connect();
        const db = mockDb.client;
        await db.query('INSERT INTO tenants (id, name) VALUES ($1, $2), ($3, $4)', [tenantA, `Writes A ${tenantA}`, tenantB, `Writes B ${tenantB}`]);
        const user = (userId: string, role: string, tenant: string | null, region: string | null) =>
            db.query(
                `INSERT INTO users (id, email, password_hash, first_name, last_name, role, tenant_id, region)
                 VALUES ($1, $2, 'x', 'Writes', 'Test', $3, $4, $5)`,
                [userId, `writes-${userId}@example.org`, role, tenant, region],
            );
        await user(id.managerA, 'regional_manager', tenantA, 'Rift Valley');
        await user(id.managerB, 'regional_manager', tenantB, 'Rift Valley');
        await user(id.officerB, 'extension_officer', tenantB, 'Rift Valley');
        await user(id.admin, 'admin', null, null);
        await db.query(
            `INSERT INTO farmers (id, first_name, last_name, region, tenant_id, assigned_officer_id, is_active)
             VALUES ($1, 'Writes', 'Farmer', 'Rift Valley', $2, $3, true)`,
            [id.farmB, tenantB, id.officerB],
        );
        // Two farmers who sent STOP, their numbers stored with spaces and with dashes.
        for (const [farmerId, phone] of [[id.stoppedSpaced, '+254 711 000 104'], [id.stoppedDashed, '0711-000-105']]) {
            await db.query(
                `INSERT INTO farmers (id, first_name, last_name, region, tenant_id, phone, sms_opt_out, is_active)
                 VALUES ($1, 'Stopped', 'Farmer', 'Rift Valley', $2, $3, true, true)`,
                [farmerId, tenantB, phone],
            );
        }
        for (const visitId of visits) {
            await db.query('INSERT INTO visits (id, farmer_id, officer_id) VALUES ($1, $2, $3)', [visitId, id.farmB, id.officerB]);
        }
        await db.query('INSERT INTO chat_conversations (id, farmer_id, officer_id) VALUES ($1, $2, $3)', [id.conversation, id.farmB, id.officerB]);
    });

    afterAll(async () => {
        const db = mockDb.client;
        if (!db) return;
        await db.query('DELETE FROM chat_conversations WHERE id = $1', [id.conversation]);
        await db.query('DELETE FROM visits WHERE id = ANY($1::uuid[])', [visits]);
        await db.query('DELETE FROM farmers WHERE id = ANY($1::uuid[])', [farmers]);
        await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[id.managerA, id.managerB, id.officerB, id.admin]]);
        await db.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [[tenantA, tenantB]]);
        await db.end();
    });

    it("refuses a manager another organisation's visits in a region of the same name, and deletes nothing", async () => {
        const result = await bulkOperationsService.bulkDeleteVisits({ ids: [id.visitKept] }, { userId: id.managerA, role: 'regional_manager' });
        expect(result).toMatchObject({ processed: 0, failed: 1 });
        expect(await visitExists(id.visitKept)).toBe(true);
    });

    it("lets the manager of the visit's own organisation delete it", async () => {
        const result = await bulkOperationsService.bulkDeleteVisits({ ids: [id.visitDeleted] }, { userId: id.managerB, role: 'regional_manager' });
        expect(result).toMatchObject({ processed: 1, failed: 0 });
        expect(await visitExists(id.visitDeleted)).toBe(false);
    });

    it('lets an administrator delete any visit', async () => {
        const result = await bulkOperationsService.bulkDeleteVisits({ ids: [id.visitByAdmin] }, { userId: id.admin, role: 'admin' });
        expect(result).toMatchObject({ processed: 1, failed: 0 });
    });

    it("refuses a manager another organisation's farmer conversation, and opens it to that organisation's manager", async () => {
        await expect(assertConversationAccess({ userId: id.managerA, role: 'regional_manager' }, id.conversation)).rejects.toMatchObject({ statusCode: 403 });
        await expect(assertConversationAccess({ userId: id.managerB, role: 'regional_manager' }, id.conversation)).resolves.toMatchObject({ kind: 'farmer_thread' });
    });

    it("keeps another organisation's conversations out of a manager's list, and lists them to that organisation's manager", async () => {
        const listed = async (userId: string) => {
            const params: unknown[] = [];
            const scope = await farmerThreadScope({ userId, role: 'regional_manager' } as never, params);
            const { rows } = await mockDb.client!.query<{ id: string }>(
                `SELECT cv.id FROM chat_conversations cv LEFT JOIN farmers f ON f.id = cv.farmer_id WHERE cv.id = $${params.length + 1} AND ${scope}`,
                [...params, id.conversation],
            );
            return rows.length;
        };
        expect(await listed(id.managerA)).toBe(0);
        expect(await listed(id.managerB)).toBe(1);
    });

    it("refuses a manager a message to, or a new conversation with, another organisation's farmer", async () => {
        await expect(checkMessageAccess({ userId: id.managerA, role: 'regional_manager' }, { farmerId: id.farmB })).rejects.toMatchObject({ statusCode: 403 });
        await expect(checkMessageAccess({ userId: id.managerB, role: 'regional_manager' }, { farmerId: id.farmB })).resolves.toBe(id.farmB);
        await expect(resolveRegionalManagerParticipants({ userId: id.managerA, role: 'regional_manager' } as never, id.farmB)).rejects.toMatchObject({ statusCode: 403 });
        await expect(resolveRegionalManagerParticipants({ userId: id.managerB, role: 'regional_manager' } as never, id.farmB)).resolves.toMatchObject({ targetFarmerId: id.farmB, targetOfficerId: id.officerB });
    });

    it('finds farmers who sent STOP whatever the spelling of their number, and every spelling of a recipient', async () => {
        const optedOut = await optedOutRecipients(['+254711000104', '0711000104', '+254711000105', '+254711000199']);
        expect([...optedOut].sort()).toEqual(['+254711000104', '+254711000105', '0711000104']);
    });
});
