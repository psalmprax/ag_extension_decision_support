import express from 'express';
import request from 'supertest';
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import users from '@/routes/users';

const mockDb: { client: Client | null } = { client: null };
jest.mock('@/services/databaseService', () => ({
    getPool: () => mockDb.client,
    query: (sql: string, params: unknown[]) => mockDb.client!.query(sql, params),
}));
jest.mock('@/middleware/authorize', () => ({
    authorize: (roles: string[]) => (req: Request, res: Response, next: NextFunction) => {
        const role = req.get('x-test-role') || 'admin';
        if (!roles.includes(role)) { res.sendStatus(403); return; }
        req.user = { userId: req.get('x-test-user') || '', email: 'synthetic@example.org', role, isDemo: false } as Request['user'];
        next();
    },
}));
jest.mock('@/services/sessionService', () => ({ revokeAllUserSessions: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const tenantA = randomUUID(), tenantB = randomUUID();
const ids = { admin: randomUUID(), root: randomUUID(), manager: randomUUID(), mine: randomUUID(), other: randomUUID(), orphan: randomUUID(), remote: randomUUID() };
const app = express(); app.use('/users', users);
const get = (actor: string, path = '', role = 'admin') => request(app).get('/users' + path).set('x-test-user', actor).set('x-test-role', role);
const visible = (body: { data: Array<{id:string}> }) => body.data.map(row => row.id);

(url ? describe : describe.skip)('user directory tenant boundaries on migrated PostgreSQL', () => {
    beforeAll(async () => {
        const db = new Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 4000 });
        mockDb.client = db; await db.connect();
        await db.query('INSERT INTO tenants(id,name) VALUES($1,$2),($3,$4)', [tenantA, 'Directory A', tenantB, 'Directory B']);
        for (const [id, role, tenant, region, global] of [
            [ids.admin, 'admin', tenantA, 'Central', false], [ids.root, 'admin', tenantA, 'Central', true],
            [ids.manager, 'regional_manager', tenantA, 'Central', false], [ids.mine, 'extension_officer', tenantA, 'Central', false],
            [ids.other, 'extension_officer', tenantB, 'Central', false], [ids.orphan, 'extension_officer', null, 'Central', false],
            [ids.remote, 'extension_officer', tenantA, 'North', false],
        ] as const) {
            await db.query('INSERT INTO users(id,email,password_hash,first_name,last_name,role,tenant_id,region,is_system_admin,is_active,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,true,false)',
                [id, id + '@example.org', 'x', 'Directory', 'Actor', role, tenant, region, global]);
        }
    });
    afterAll(async () => {
        const db = mockDb.client; if (!db) return;
        try {
            await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [Object.values(ids)]);
            await db.query('DELETE FROM tenants WHERE id=ANY($1::uuid[])', [[tenantA, tenantB]]);
        } finally { await db.end(); }
    });
    it('scopes list, detail and picker to the tenant, excluding unassigned accounts', async () => {
        const list = await get(ids.admin); expect(list.status).toBe(200);
        expect(visible(list.body)).toEqual(expect.arrayContaining([ids.mine, ids.remote]));
        expect(visible(list.body)).not.toContain(ids.other);
        expect(visible(list.body)).not.toContain(ids.orphan);
        expect((await get(ids.admin, '/' + ids.other)).status).toBe(404);
        expect((await get(ids.admin, '/' + ids.orphan)).status).toBe(404);
        expect((await get(ids.admin, '/' + ids.mine)).status).toBe(200);
        expect(visible((await get(ids.admin, '/role/extension_officer')).body).sort()).toEqual([ids.mine, ids.remote].sort());
    });
    it('scopes regional managers by tenant and region', async () => {
        expect(visible((await get(ids.manager, '/role/extension_officer', 'regional_manager')).body)).toEqual([ids.mine]);
        expect((await get(ids.manager, '/' + ids.remote, 'regional_manager')).status).toBe(404);
    });
    it('allows system admins globally only while current privileges remain valid', async () => {
        expect((await get(ids.root, '/' + ids.other)).status).toBe(200);
        const db = mockDb.client!;
        await db.query('UPDATE users SET is_system_admin=false WHERE id=$1', [ids.root]);
        expect((await get(ids.root, '/' + ids.other)).status).toBe(404);
        await db.query('UPDATE users SET role=$2 WHERE id=$1', [ids.root, 'farmer']);
        expect(visible((await get(ids.root)).body)).toEqual([]);
        await db.query('UPDATE users SET role=$2,is_system_admin=true,is_active=false WHERE id=$1', [ids.root,'admin']);
        expect((await get(ids.root, '/' + ids.other)).status).toBe(404);
    });
});
