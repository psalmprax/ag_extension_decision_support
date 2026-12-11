import { Client } from 'pg';
import { randomUUID } from 'node:crypto';

/**
 * The officer leaderboard against a real migrated PostgreSQL schema. Two organisations both have
 * a region of the same name, and the first has a second region whose officer has visits too (a
 * Malawi officer was once shown a Kenya officer this way). An officer or a regional manager must
 * see only their own organisation's officers in their own region, an administrator every live
 * officer, a demo session only demo officers, and anyone else no one. Point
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

import { officerGamificationService } from '@/services/officerGamificationService';

(databaseUrl ? describe : describe.skip)('who sees which officers on the leaderboard, on a real schema', () => {
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    // Unique region names, so officers already in a shared database never mix in.
    const north = `Leaderboard north ${tenantA}`;
    const south = `Leaderboard south ${tenantA}`;
    const id = {
        officerNorth: randomUUID(), peerNorth: randomUUID(), managerNorth: randomUUID(), officerSouth: randomUUID(),
        otherOrgNorth: randomUUID(), demoNorth: randomUUID(), leaverNorth: randomUUID(), noRegionA: randomUUID(),
        admin: randomUUID(), farmerUser: randomUUID(), farm: randomUUID(),
    };
    const names: Record<string, string> = {
        [id.officerNorth]: 'officerNorth', [id.peerNorth]: 'peerNorth', [id.managerNorth]: 'managerNorth',
        [id.officerSouth]: 'officerSouth', [id.otherOrgNorth]: 'otherOrgNorth', [id.demoNorth]: 'demoNorth',
        [id.leaverNorth]: 'leaverNorth', [id.noRegionA]: 'noRegionA',
    };
    const officers = Object.keys(names);

    async function board(userId: string, role: string, isDemo = false): Promise<string[]> {
        const rows = await officerGamificationService.getLeaderboard({ userId, role, isDemo }, 30, 500);
        return rows.map(row => names[row.officerId]).filter(Boolean).sort();
    }

    beforeAll(async () => {
        mockDb.client = new Client({ connectionString: databaseUrl });
        await mockDb.client.connect();
        const db = mockDb.client;
        await db.query('INSERT INTO tenants (id, name) VALUES ($1, $2), ($3, $4)', [tenantA, `Board A ${tenantA}`, tenantB, `Board B ${tenantB}`]);
        const user = (userId: string, role: string, tenant: string | null, region: string | null, isDemo = false, isActive = true) =>
            db.query(
                `INSERT INTO users (id, email, password_hash, first_name, last_name, role, tenant_id, region, is_demo, is_active)
                 VALUES ($1, $2, 'x', 'Board', 'Test', $3, $4, $5, $6, $7)`,
                [userId, `board-${userId}@example.org`, role, tenant, region, isDemo, isActive],
            );
        await user(id.officerNorth, 'extension_officer', tenantA, north);
        await user(id.peerNorth, 'extension_officer', tenantA, north);
        await user(id.managerNorth, 'regional_manager', tenantA, north);
        await user(id.officerSouth, 'extension_officer', tenantA, south);
        await user(id.otherOrgNorth, 'extension_officer', tenantB, north);
        await user(id.demoNorth, 'extension_officer', null, north, true);
        // An officer whose account was switched off, and one with no region on record.
        await user(id.leaverNorth, 'extension_officer', tenantA, north, false, false);
        await user(id.noRegionA, 'extension_officer', tenantA, null);
        await user(id.admin, 'admin', null, null);
        await user(id.farmerUser, 'farmer', tenantA, north);
        await db.query(`INSERT INTO farmers (id, first_name, last_name, region, tenant_id) VALUES ($1, 'Board', 'Farm', $2, $3)`, [id.farm, north, tenantA]);
        // Everyone on staff, the manager included, completed a visit two days ago.
        await db.query(
            `INSERT INTO visits (officer_id, farmer_id, status, completed_at)
             SELECT officer, $2, 'completed', NOW() - INTERVAL '2 days' FROM unnest($1::uuid[]) AS officer`,
            [officers, id.farm],
        );
    });

    afterAll(async () => {
        const db = mockDb.client;
        if (!db) return;
        await db.query('DELETE FROM visits WHERE officer_id = ANY($1::uuid[])', [officers]);
        await db.query('DELETE FROM farmers WHERE id = $1', [id.farm]);
        await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[...officers, id.admin, id.farmerUser]]);
        await db.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [[tenantA, tenantB]]);
        await db.end();
    });

    it("shows an officer only their own organisation's officers in their region", async () => {
        expect(await board(id.officerNorth, 'extension_officer')).toEqual(['managerNorth', 'officerNorth', 'peerNorth']);
        expect(await board(id.officerSouth, 'extension_officer')).toEqual(['officerSouth']);
    });

    it("shows a regional manager the same: their organisation's officers in their region", async () => {
        expect(await board(id.managerNorth, 'regional_manager')).toEqual(['managerNorth', 'officerNorth', 'peerNorth']);
    });

    it('shows no one to staff whose account is switched off or who have no region on record', async () => {
        expect(await board(id.leaverNorth, 'extension_officer')).toEqual([]);
        expect(await board(id.noRegionA, 'extension_officer')).toEqual([]);
    });

    it('shows an administrator every active live officer, a demo session only demo officers, a farmer no one', async () => {
        expect(await board(id.admin, 'admin')).toEqual(['managerNorth', 'noRegionA', 'officerNorth', 'officerSouth', 'otherOrgNorth', 'peerNorth']);
        expect(await board(id.demoNorth, 'extension_officer', true)).toEqual(['demoNorth']);
        expect(await board(id.farmerUser, 'farmer')).toEqual([]);
    });
});
