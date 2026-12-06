import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * The shared farmer visibility rule (farmerScopeSql), and the farm map's count built on it, run
 * against a real migrated PostgreSQL schema. Two organisations both have a "Rift Valley": a manager
 * must see only their own organisation's farmers there, and the Farmers list (built with Prisma)
 * must show the same farmers as the map. Point FARMER_SCOPE_TEST_DATABASE_URL at a disposable
 * database; every row this test writes is removed.
 */
const databaseUrl = process.env.FARMER_SCOPE_TEST_DATABASE_URL;
const mockDb: { client: Client | null; prisma: PrismaClient | null } = { client: null, prisma: null };

jest.mock('@/services/databaseService', () => ({
    query: (text: string, params?: unknown[]) => {
        if (!mockDb.client) throw new Error('no test database');
        return mockDb.client.query(text, params);
    },
}));
jest.mock('@/services/prismaService', () => ({
    getPrisma: () => {
        if (!mockDb.prisma) throw new Error('no test database');
        return mockDb.prisma;
    },
}));

import { farmerScopeSql, type ScopePrincipal } from '@/services/access/farmerScope';
import { fetchCoverage } from '@/routes/worldmonitor';
import { farmerListWhere } from '@/services/access/farmerListScope';
import { linkedDemoSql } from '@/services/demoScope';

(databaseUrl ? describe : describe.skip)('who sees which farmers, on a real schema', () => {
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const id = {
        managerA: randomUUID(), officerA: randomUUID(), managerB: randomUUID(), demoOfficer: randomUUID(), admin: randomUUID(),
        mappedA: randomUUID(), unmappedA: randomUUID(), farmB: randomUUID(), demoLinked: randomUUID(), erased: randomUUID(),
        flagless: randomUUID(), offMap: randomUUID(),
    };
    const names: Record<string, string> = {
        [id.mappedA]: 'mappedA', [id.unmappedA]: 'unmappedA', [id.farmB]: 'farmB', [id.demoLinked]: 'demoLinked', [id.erased]: 'erased',
        [id.flagless]: 'flagless', [id.offMap]: 'offMap',
    };

    /** The Farmers list's own query, run through Prisma, narrowed to this test's farmers. */
    async function listed(userId: string, role: string): Promise<string[]> {
        const where = await farmerListWhere({ userId, role });
        if (!where) return [];
        const rows = await mockDb.prisma!.farmer.findMany({ where: { AND: [where, { id: { in: Object.keys(names) } }] }, select: { id: true } });
        return rows.map(row => names[row.id]).sort();
    }

    async function visible(principal: ScopePrincipal): Promise<string[]> {
        const scope = await farmerScopeSql(principal, 'f', 2);
        const { rows } = await mockDb.client!.query<{ id: string }>(
            `SELECT f.id FROM farmers f WHERE f.id = ANY($1::uuid[]) AND ${scope.sql}`,
            [Object.keys(names), ...scope.params],
        );
        return rows.map(row => names[row.id]).sort();
    }

    beforeAll(async () => {
        mockDb.client = new Client({ connectionString: databaseUrl });
        await mockDb.client.connect();
        mockDb.prisma = new PrismaClient({ datasourceUrl: databaseUrl });
        const db = mockDb.client;
        await db.query('INSERT INTO tenants (id, name) VALUES ($1, $2), ($3, $4)', [tenantA, `Scope A ${tenantA}`, tenantB, `Scope B ${tenantB}`]);
        const user = (userId: string, role: string, tenant: string | null, region: string | null, isDemo = false) =>
            db.query(
                `INSERT INTO users (id, email, password_hash, first_name, last_name, role, tenant_id, region, is_demo)
                 VALUES ($1, $2, 'x', 'Scope', 'Test', $3, $4, $5, $6)`,
                [userId, `scope-${userId}@example.org`, role, tenant, region, isDemo],
            );
        await user(id.managerA, 'regional_manager', tenantA, 'Rift Valley');
        await user(id.officerA, 'extension_officer', tenantA, 'Rift Valley');
        await user(id.managerB, 'regional_manager', tenantB, 'Rift Valley');
        await user(id.demoOfficer, 'extension_officer', tenantA, 'Rift Valley', true);
        await user(id.admin, 'admin', null, null);
        const farmer = (farmerId: string, tenant: string, officer: string | null, lat: number | null, active: boolean | null = true) =>
            db.query(
                `INSERT INTO farmers (id, first_name, last_name, region, tenant_id, assigned_officer_id, location_lat, location_lng, is_active)
                 VALUES ($1, 'Scope', 'Farmer', 'Rift Valley', $2, $3, $4, $5, $6)`,
                [farmerId, tenant, officer, lat, lat === null ? null : 36.07, active],
            );
        await farmer(id.mappedA, tenantA, id.officerA, -0.28);
        await farmer(id.unmappedA, tenantA, null, null);
        await farmer(id.farmB, tenantB, null, -0.3);
        await farmer(id.demoLinked, tenantA, id.demoOfficer, -0.29);
        await farmer(id.erased, tenantA, null, null, false);
        // An older row whose active flag was never set: it is not erased.
        await farmer(id.flagless, tenantA, null, null, null);
        // A latitude out of range (a typo stored before positions were checked): not a position.
        await farmer(id.offMap, tenantA, null, 95);
    });

    afterAll(async () => {
        const db = mockDb.client;
        if (!db) return;
        await db.query('DELETE FROM farmers WHERE id = ANY($1::uuid[])', [Object.keys(names)]);
        await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[id.managerA, id.officerA, id.managerB, id.demoOfficer, id.admin]]);
        await db.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [[tenantA, tenantB]]);
        await db.end();
        await mockDb.prisma?.$disconnect();
    });

    it('shows a manager their region in their own organisation only, though another has a region of the same name', async () => {
        expect(await visible({ userId: id.managerA, role: 'regional_manager' })).toEqual(['erased', 'flagless', 'mappedA', 'offMap', 'unmappedA']);
        expect(await visible({ userId: id.managerB, role: 'regional_manager' })).toEqual(['farmB']);
    });

    it('runs for a demo session too, which sees demo records only and binds no organisation', async () => {
        // A real farmer linked to a demo officer is not a demo record either.
        expect(await visible({ userId: id.managerA, role: 'regional_manager', isDemo: true })).toEqual([]);
    });

    it('shows an officer their own farmers only', async () => {
        expect(await visible({ userId: id.officerA, role: 'extension_officer' })).toEqual(['mappedA']);
    });

    it('hides from real accounts a real farmer whose officer is a demo account, as the Farmers list does', async () => {
        expect(await visible({ userId: id.admin, role: 'admin' })).toEqual(['erased', 'farmB', 'flagless', 'mappedA', 'offMap', 'unmappedA']);
    });

    it('counts for the map the mapped and unmapped farmers in view, leaving erased farmers out', async () => {
        const scope = await farmerScopeSql({ userId: id.managerA, role: 'regional_manager' }, 'f', 1);
        // offMap's latitude is out of range: it counts as no saved location, not as mapped.
        expect(await fetchCoverage([scope.sql], scope.params)).toEqual({ mapped: 1, unmapped: 3 });
    });

    it('hides from real accounts the visits and messages of a farmer linked to a demo account, as it hides the farmer', async () => {
        const { rows } = await mockDb.client!.query<{ farmer_id: string }>(
            `SELECT r.farmer_id FROM unnest($1::uuid[]) AS r(farmer_id) WHERE ${linkedDemoSql('r', null)}`,
            [[id.mappedA, id.demoLinked]],
        );
        expect(rows.map(row => names[row.farmer_id])).toEqual(['mappedA']);
    });

    it('lists on the Farmers page the farmers the map counts: not erased, an empty flag included', async () => {
        expect(await listed(id.managerA, 'regional_manager')).toEqual(['flagless', 'mappedA', 'offMap', 'unmappedA']);
        expect(await listed(id.managerB, 'regional_manager')).toEqual(['farmB']);
        expect(await listed(id.officerA, 'extension_officer')).toEqual(['mappedA']);
    });
});
