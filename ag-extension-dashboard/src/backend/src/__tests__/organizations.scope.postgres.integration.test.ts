import express from 'express';
import request from 'supertest';
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import organizations from '@/routes/organizations';

const mockDb: { client: Client | null } = { client: null };
jest.mock('@/services/databaseService', () => ({
    query: (sql: string, params: unknown[]) => mockDb.client!.query(sql, params),
}));
jest.mock('@/middleware/authorize', () => ({
    authorize: (roles: string[]) => (req: Request, res: Response, next: NextFunction) => {
        const role = req.get('x-test-role') || 'admin';
        if (!roles.includes(role)) { res.sendStatus(403); return; }
        req.user = { userId: req.get('x-test-user') || '', email: 'synthetic@example.org', role, isDemo: req.get('x-test-demo') === 'true' } as Request['user'];
        next();
    },
}));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const tenantA = randomUUID(), tenantB = randomUUID(), admin = randomUUID(), system = randomUUID(), officer = randomUUID();
const app = express(); app.use(express.json()); app.use('/organizations', organizations);
const get = (user: string, tenant?: string, role = 'admin') => request(app).get('/organizations/config' + (tenant ? '?tenantId=' + tenant : '')).set('x-test-user', user).set('x-test-role', role);
const patch = (user: string, tenant: string, name: string) => request(app).patch('/organizations/config?tenantId=' + tenant).set('x-test-user', user).send({ name });

(url ? describe : describe.skip)('organisation configuration on migrated PostgreSQL', () => {
    beforeAll(async () => {
        const db = new Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 4000 });
        mockDb.client = db; await db.connect();
        await db.query('INSERT INTO tenants(id,name) VALUES($1,$2),($3,$4)', [tenantA, 'Tenant A', tenantB, 'Tenant B']);
        for (const [id, role, global] of [[admin, 'admin', false], [system, 'admin', true], [officer, 'extension_officer', false]] as const) {
            await db.query('INSERT INTO users(id,email,password_hash,first_name,last_name,role,tenant_id,is_system_admin,is_active,is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,true,false)',
                [id, id + '@example.org', 'x', 'Test', 'Actor', role, tenantA, global]);
        }
    });
    afterAll(async () => {
        const db = mockDb.client;
        if (!db) return;
        try {
            await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[admin, system, officer]]);
            await db.query('DELETE FROM tenants WHERE id=ANY($1::uuid[])', [[tenantA, tenantB]]);
        } finally { await db.end(); }
    });
    it('allows own tenant and rejects cross-tenant read/write without revealing existence', async () => {
        expect((await get(admin)).body.data.id).toBe(tenantA);
        expect((await get(admin, tenantB)).status).toBe(403);
        expect((await get(admin, randomUUID())).status).toBe(403);
        expect((await patch(admin, tenantB, 'Unauthorized')).status).toBe(403);
        expect((await patch(admin, tenantA, 'Updated A')).status).toBe(200);
        expect((await get(officer, tenantB, 'extension_officer')).status).toBe(403);
    });
    it('allows a current system admin across tenants but immediately rejects revoked privileges', async () => {
        expect((await get(system, tenantB)).body.data.id).toBe(tenantB);
        expect((await patch(system, tenantB, 'Updated B')).status).toBe(200);
        await mockDb.client!.query('UPDATE users SET is_system_admin=false WHERE id=$1', [system]);
        try {
            expect((await get(system, tenantB)).status).toBe(403);
            expect((await patch(system, tenantB, 'Unauthorized')).status).toBe(403);
        } finally { await mockDb.client!.query('UPDATE users SET is_system_admin=true WHERE id=$1', [system]); }
    });
    it('rejects stale admin roles, inactive accounts, demo writes and malformed targets', async () => {
        const db = mockDb.client!;
        expect((await get(officer, tenantA)).status).toBe(403);
        expect((await patch(officer, tenantA, 'Unauthorized')).status).toBe(403);
        await db.query('UPDATE users SET is_active=false WHERE id=$1', [admin]);
        try { expect((await get(admin)).status).toBe(403); expect((await patch(admin, tenantA, 'Unauthorized')).status).toBe(403); }
        finally { await db.query('UPDATE users SET is_active=true WHERE id=$1', [admin]); }
        expect((await patch(system, tenantA, 'Unauthorized').set('x-test-demo', 'true')).status).toBe(403);
        await db.query('UPDATE users SET is_demo=true WHERE id=$1', [system]);
        try { expect((await get(system, tenantB)).status).toBe(403); expect((await patch(system, tenantA, 'Unauthorized')).status).toBe(403); }
        finally { await db.query('UPDATE users SET is_demo=false WHERE id=$1', [system]); }
        expect((await get(admin, 'not-a-uuid')).status).toBe(400);
    });
});
