/**
 * A demo account is read-only whatever its role. Session tokens carry no demo claim, so the flag
 * comes from the account on every request: the system administrator kept as a demo while its
 * password is the public one must not get an administrator's session.
 */
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { config } from '@/config';
import { authorize, optionalAuth } from '@/middleware/authorize';
import { demoSessionGuard } from '@/middleware/demoSessionGuard';
import { query } from '@/services/databaseService';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

let counter = 0;
/** A token as login signs it: user, email and role only. */
const adminToken = () => {
    counter += 1;
    return jwt.sign({ userId: `admin-${counter}`, email: 'admin@agridemo.com', role: 'admin' }, config.jwt.secret as string, { expiresIn: '1h' });
};

function app() {
    const server = express();
    server.use(optionalAuth, demoSessionGuard);
    server.get('/api/v1/auth/me', authorize(['admin']), (req, res) => res.json({ isDemo: req.user?.isDemo }));
    server.post('/api/v1/users', authorize(['admin']), (_req, res) => res.status(201).json({ created: true }));
    return server;
}

function accountIsDemo(isDemo: boolean) {
    jest.mocked(query).mockImplementation((async (sql: string) => (/FROM user_sessions/.test(sql)
        ? { rows: [{ is_revoked: false, is_active: true, expires_at: '2099-01-01T00:00:00Z', is_demo: isDemo }], rowCount: 1 }
        : { rows: [], rowCount: 0 })) as never);
}

describe('a demo account\'s session', () => {
    it('is a demo session for an administrator account kept as a demo, so it cannot change anything', async () => {
        accountIsDemo(true);
        const token = adminToken();
        const read = await request(app()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
        expect(read.body.isDemo).toBe(true);
        const write = await request(app()).post('/api/v1/users').set('Authorization', `Bearer ${token}`);
        expect(write.status).toBe(403);
        expect(write.body.code).toBe('DEMO_READ_ONLY');
    });

    it('is a normal session once the account is real (its password made private)', async () => {
        accountIsDemo(false);
        const token = adminToken();
        expect((await request(app()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`)).body.isDemo).toBe(false);
        expect((await request(app()).post('/api/v1/users').set('Authorization', `Bearer ${token}`)).status).toBe(201);
    });
});

describe('what a demo administrator session may read', () => {
    it('only the demo\'s own pages, not the administrator\'s', async () => {
        accountIsDemo(true);
        const server = app();
        server.get('/api/v1/users/all', authorize(['admin']), (_req, res) => res.json({ everyone: true }));
        const response = await request(server).get('/api/v1/users/all').set('Authorization', `Bearer ${adminToken()}`);
        expect(response.status).toBe(403);
        expect(response.body.code).toBe('DEMO_READ_ONLY');
    });
});
