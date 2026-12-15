import request from 'supertest';
import app from '../app';
import { makeOfficerToken } from './helpers/setupMocks';

// ─── Mocks ───────────────────────────────────────────────────────────────────

jest.mock('../services/databaseService', () => {
    const query = jest.fn();
    const txClient = {
        query: jest.fn((sql: string, params?: unknown[]) => {
            if (
                sql.startsWith('SAVEPOINT') ||
                sql.startsWith('RELEASE SAVEPOINT') ||
                sql.startsWith('ROLLBACK TO SAVEPOINT') ||
                sql.includes('pg_advisory_xact_lock')
            ) {
                return Promise.resolve({ rows: [], rowCount: 0 });
            }
            if (sql.includes('WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE')) {
                const rows = (params?.[0] as string[]).map(id => ({
                    id, role: id === 'admin-1' ? 'admin' : 'extension_officer',
                    is_active: true, is_system_admin: false, tenant_id: 'test-org', is_demo: false,
                }));
                return Promise.resolve({ rows, rowCount: rows.length });
            }
            return query(sql, params);
        }),
    };
    return {
        initializeDatabase: jest.fn(),
        getPool: jest.fn(() => ({ query: jest.fn() })),
        query,
        withTransaction: jest.fn(async (cb: (client: typeof txClient) => Promise<unknown>) => cb(txClient)),
    };
});

jest.mock('../services/cacheService', () => ({
    initializeDatabase: jest.fn(),
    getCache: jest.fn(() => null),
    cacheGet: jest.fn().mockResolvedValue(null),
    cacheSet: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../utils/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// Admin-only endpoints
jest.mock('../middleware/authorize', () => ({
    authorize: () => (req: { user?: unknown; headers?: { authorization?: string } }, res: { status: (code: number) => { json: (body: unknown) => void } }, next: () => void) => {
        if (!req.headers?.authorization) {
            res.status(401).json({ success: false, error: 'Authentication required' });
            return;
        }
        req.user = { userId: 'admin-1', role: 'admin', email: 'admin@example.com' };
        next();
    },
    optionalAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
    AuthRequest: jest.fn(),
    UserRole: ['admin', 'regional_manager', 'extension_officer', 'farmer'],
}));

jest.mock('../services/sessionService', () => ({
    acquireUserSessionLock: jest.fn().mockResolvedValue(undefined),
    revokeAllUserSessions: jest.fn().mockResolvedValue(0),
    revokeAllUserSessionsInTransaction: jest.fn().mockResolvedValue({ revokedCount: 0, tokenHashes: [] }),
    publishSessionRevocations: jest.fn(),
}));

jest.mock('bcryptjs', () => ({
    hash: jest.fn().mockResolvedValue('$2a$10$hashedpassword'),
}));

import { query, getPool } from '../services/databaseService';
import {
    acquireUserSessionLock,
    revokeAllUserSessions,
    revokeAllUserSessionsInTransaction,
    publishSessionRevocations,
} from '../services/sessionService';
const mockQuery = query as jest.Mock;
const mockGetPool = getPool as jest.Mock;
const mockAcquireUserSessionLock = jest.mocked(acquireUserSessionLock);
const mockRevokeAllUserSessions = jest.mocked(revokeAllUserSessions);
const mockRevokeAllUserSessionsInTransaction = jest.mocked(revokeAllUserSessionsInTransaction);
const mockPublishSessionRevocations = jest.mocked(publishSessionRevocations);

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('Users Route — Mapper-before-response: mapUserPublicRows + mapUserPublicRow + mapUserRows', () => {
    let adminToken: string;

    beforeAll(() => {
        adminToken = makeOfficerToken({ userId: 'admin-1', role: 'admin', email: 'admin@example.com' });
    });

    beforeEach(() => {
        mockQuery.mockReset();
        mockGetPool.mockReset();
        mockGetPool.mockImplementation(() => ({ query: jest.fn() }));
    });

    it('GET / returns camelCase UserPublicDTO[] from snake_case rows', async () => {
        const userRow = {
            id: 'user-1',
            email: 'jane@example.com',
            first_name: 'Jane',
            last_name: 'Banda',
            role: 'extension_officer',
            region: 'Central',
            phone: '+265999000111',
            is_active: true,
            preferred_language: 'en',
            avatar_url: 'https://example.com/avatar.jpg',
            last_login: '2024-12-15T10:00:00Z',
        };
        mockQuery.mockResolvedValueOnce({ rows: [userRow], rowCount: 1 });

        const response = await request(app)
            .get('/api/v1/users')
            .set('Authorization', `Bearer ${adminToken}`);

        expect(response.status).toBe(200);
        const first = response.body.data[0];
        // snake_case → camelCase
        expect(first.id).toBe('user-1');
        expect(first.email).toBe('jane@example.com');
        expect(first.firstName).toBe('Jane');
        expect(first.lastName).toBe('Banda');
        expect(first.role).toBe('extension_officer');
        expect(first.region).toBe('Central');
        expect(first.phone).toBe('+265999000111');
        expect(first.isActive).toBe(true);
        expect(first.preferredLanguage).toBe('en');
        expect(first.avatarUrl).toBe('https://example.com/avatar.jpg');
        expect(first.lastLogin).toBe('2024-12-15T10:00:00Z');
        // Must NOT leak snake_case
        expect(first.first_name).toBeUndefined();
        expect(first.last_name).toBeUndefined();
        expect(first.is_active).toBeUndefined();
        expect(first.preferred_language).toBeUndefined();
        expect(first.avatar_url).toBeUndefined();
        expect(first.last_login).toBeUndefined();
    });

    it('GET /:id returns camelCase UserPublicDTO from snake_case row', async () => {
        const userRow = {
            id: 'user-1',
            email: 'jane@example.com',
            first_name: 'Jane',
            last_name: 'Banda',
            role: 'extension_officer',
            region: 'Central',
            phone: null,
            is_active: true,
            preferred_language: 'ny',
            avatar_url: null,
            last_login: null,
        };
        mockQuery.mockResolvedValueOnce({ rows: [userRow], rowCount: 1 });

        const response = await request(app)
            .get('/api/v1/users/user-1')
            .set('Authorization', `Bearer ${adminToken}`);

        expect(response.status).toBe(200);
        expect(response.body.data.firstName).toBe('Jane');
        expect(response.body.data.preferredLanguage).toBe('ny');
        expect(response.body.data.lastLogin).toBeNull();
        expect(response.body.data.first_name).toBeUndefined();
    });

    it('POST / invokes mapUserPublicRow on the INSERT ... RETURNING row', async () => {
        const insertedRow = {
            id: 'user-new',
            email: 'new@example.com',
            first_name: 'New',
            last_name: 'User',
            role: 'farmer',
            region: null,
            phone: null,
            is_active: true,
            preferred_language: null,
            avatar_url: null,
            last_login: null,
        };
        mockQuery.mockResolvedValueOnce({ rows: [insertedRow], rowCount: 1 });

        const response = await request(app)
            .post('/api/v1/users')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ email: 'new@example.com', password: 'secret123', first_name: 'New', last_name: 'User' });

        expect(response.status).toBe(201);
        expect(response.body.data.id).toBe('user-new');
        expect(response.body.data.firstName).toBe('New');
        expect(response.body.data.isActive).toBe(true);
        // Must NOT leak snake_case
        expect(response.body.data.first_name).toBeUndefined();
        expect(response.body.data.is_active).toBeUndefined();
    });

    it('POST / accepts camelCase firstName, lastName, and country', async () => {
        const insertedRow = {
            id: 'user-camel',
            email: 'camel@example.com',
            first_name: 'Kiprono',
            last_name: 'Rotich',
            role: 'extension_officer',
            region: 'Rift Valley',
            country: 'Kenya',
            phone: '+254712345678',
            is_active: true,
            preferred_language: null,
            avatar_url: null,
            last_login: null,
        };
        mockQuery.mockResolvedValueOnce({ rows: [insertedRow], rowCount: 1 });

        const response = await request(app)
            .post('/api/v1/users')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
                email: 'camel@example.com',
                password: 'password123',
                firstName: 'Kiprono',
                lastName: 'Rotich',
                country: 'Kenya',
                region: 'Rift Valley',
                phone: '+254712345678',
            });

        expect(response.status).toBe(201);
        expect(response.body.data.id).toBe('user-camel');
        expect(response.body.data.firstName).toBe('Kiprono');
        expect(response.body.data.lastName).toBe('Rotich');
        expect(response.body.data.country).toBe('Kenya');
        expect(response.body.data.first_name).toBeUndefined();
    });

    it('POST / gracefully falls back if country column does not exist (e.g. pending migration)', async () => {
        // First query fails with missing column error (42703)
        const missingColumnErr = Object.assign(new Error('column "country" of relation "users" does not exist'), { code: '42703' });
        const fallbackRow = {
            id: 'user-fallback',
            email: 'fallback@example.com',
            first_name: 'Grace',
            last_name: 'Hopper',
            role: 'extension_officer',
            region: 'Eastern',
            phone: '+254700000000',
            is_active: true,
            preferred_language: null,
            avatar_url: null,
            last_login: null,
        };

        mockQuery
            .mockRejectedValueOnce(missingColumnErr)
            .mockResolvedValueOnce({ rows: [fallbackRow], rowCount: 1 });

        const response = await request(app)
            .post('/api/v1/users')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
                email: 'fallback@example.com',
                password: 'password123',
                firstName: 'Grace',
                lastName: 'Hopper',
                country: 'Kenya',
                region: 'Eastern',
                phone: '+254700000000',
            });

        expect(response.status).toBe(201);
        expect(response.body.data.id).toBe('user-fallback');
        expect(response.body.data.firstName).toBe('Grace');
        expect(response.body.data.lastName).toBe('Hopper');
        const inserts = mockQuery.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO users'));
        expect(inserts).toHaveLength(2);
        // Both insert variants include the creator's tenant in the same transaction.
        for (const [sql, params] of inserts) {
            expect(sql).toContain('tenant_id');
            expect(params[params.length - 1]).toBe('test-org');
        }
    });

    it('GET / gracefully falls back if country column does not exist (code 42703)', async () => {
        const missingColumnErr = Object.assign(new Error('column "country" does not exist'), { code: '42703' });
        const fallbackRow = {
            id: 'user-1',
            email: 'jane@example.com',
            first_name: 'Jane',
            last_name: 'Banda',
            role: 'extension_officer',
            region: 'Central',
            phone: '+265999000111',
            is_active: true,
            preferred_language: 'en',
            avatar_url: null,
            last_login: null,
        };

        mockQuery
            .mockRejectedValueOnce(missingColumnErr)
            .mockResolvedValueOnce({ rows: [fallbackRow], rowCount: 1 });

        const response = await request(app)
            .get('/api/v1/users')
            .set('Authorization', `Bearer ${adminToken}`);

        expect(response.status).toBe(200);
        expect(response.body.data[0].firstName).toBe('Jane');
        expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    it('GET /role/:role invokes mapUserRows (full DTO with timestamps)', async () => {
        const userRow = {
            id: 'user-1',
            email: 'jane@example.com',
            first_name: 'Jane',
            last_name: 'Banda',
            role: 'extension_officer',
            region: 'Central',
            phone: null,
            is_active: true,
            last_login: '2024-12-15T10:00:00Z',
            avatar_url: null,
            preferred_language: 'en',
            created_at: '2024-01-01T00:00:00Z',
            updated_at: '2024-12-15T10:00:00Z',
        };
        mockQuery.mockResolvedValueOnce({ rows: [userRow], rowCount: 1 });

        const response = await request(app)
            .get('/api/v1/users/role/extension_officer')
            .set('Authorization', `Bearer ${adminToken}`);

        expect(response.status).toBe(200);
        const first = response.body.data[0];
        // mapUserRow has more fields than mapUserPublicRow (createdAt, updatedAt)
        expect(first.firstName).toBe('Jane');
        expect(first.createdAt).toBe('2024-01-01T00:00:00Z');
        expect(first.updatedAt).toBe('2024-12-15T10:00:00Z');
        expect(first.first_name).toBeUndefined();
        expect(first.created_at).toBeUndefined();
    });

    it('POST / returns 503 if database pool is unavailable', async () => {
        mockGetPool.mockReturnValueOnce(null);

        const response = await request(app)
            .post('/api/v1/users')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
                email: 'test@example.com',
                password: 'password123',
                firstName: 'Test',
                lastName: 'User',
            });

        expect(response.status).toBe(503);
        expect(response.body.error).toBe('Database unavailable');
    });

    it('POST / returns 409 if email already registered (insert conflict returns 0 rows)', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

        const response = await request(app)
            .post('/api/v1/users')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({
                email: 'existing@example.com',
                password: 'password123',
                firstName: 'Existing',
                lastName: 'User',
            });

        expect(response.status).toBe(409);
        expect(response.body.error).toBe('Email already registered');
    });
});

describe('Users Route — role changes are validated and revoke sessions', () => {
    const adminToken = makeOfficerToken({ userId: 'admin-1', role: 'admin', email: 'admin@example.com' });
    const updatedRow = {
        id: 'user-2', email: 'u2@example.com', first_name: 'U', last_name: 'Two',
        role: 'farmer', region: null, country: 'Kenya', phone: null, is_active: true,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };

    beforeEach(() => {
        mockQuery.mockReset();
        mockAcquireUserSessionLock.mockReset();
        mockAcquireUserSessionLock.mockResolvedValue(undefined);
        mockRevokeAllUserSessions.mockClear();
        mockRevokeAllUserSessionsInTransaction.mockReset();
        mockRevokeAllUserSessionsInTransaction.mockResolvedValue({ revokedCount: 1, tokenHashes: ['hash-user-2'] });
        mockPublishSessionRevocations.mockClear();
        mockGetPool.mockImplementation(() => ({ query: jest.fn() }));
        mockQuery.mockResolvedValue({ rows: [updatedRow] });
    });

    it('PUT /:id with a role change revokes every session inside the transaction and publishes post-commit', async () => {
        const res = await request(app)
            .put('/api/users/user-2')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ role: 'farmer' });
        expect(res.status).toBe(200);
        expect(mockAcquireUserSessionLock).toHaveBeenCalledWith(
            expect.objectContaining({ query: expect.any(Function) }),
            'user-2'
        );
        expect(mockRevokeAllUserSessionsInTransaction).toHaveBeenCalledWith(
            expect.objectContaining({ query: expect.any(Function) }),
            'user-2'
        );
        expect(mockPublishSessionRevocations).toHaveBeenCalledWith(['hash-user-2']);
        expect(mockRevokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('PUT /:id does not publish revocation caches when transactional revocation fails', async () => {
        mockRevokeAllUserSessionsInTransaction.mockRejectedValueOnce(new Error('Session table unavailable'));
        const res = await request(app)
            .put('/api/users/user-2')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ role: 'farmer' });
        expect(res.status).toBe(500);
        expect(mockPublishSessionRevocations).not.toHaveBeenCalled();
    });

    it('PUT /:id without role/is_active changes does not revoke sessions', async () => {
        const res = await request(app)
            .put('/api/users/user-2')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ firstName: 'New' });
        expect(res.status).toBe(200);
        expect(mockAcquireUserSessionLock).not.toHaveBeenCalled();
        expect(mockRevokeAllUserSessionsInTransaction).not.toHaveBeenCalled();
        expect(mockPublishSessionRevocations).not.toHaveBeenCalled();
        expect(mockRevokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('PUT /:id rejects an unknown role (400, nothing revoked)', async () => {
        const res = await request(app)
            .put('/api/users/user-2')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ role: 'superuser' });
        expect(res.status).toBe(400);
        expect(mockRevokeAllUserSessionsInTransaction).not.toHaveBeenCalled();
        expect(mockPublishSessionRevocations).not.toHaveBeenCalled();
        expect(mockRevokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('PUT /:id blocks admin self-demotion (400)', async () => {
        const res = await request(app)
            .put('/api/users/admin-1')
            .set('Authorization', `Bearer ${adminToken}`)
            .send({ role: 'farmer' });
        expect(res.status).toBe(400);
        expect(mockRevokeAllUserSessionsInTransaction).not.toHaveBeenCalled();
        expect(mockPublishSessionRevocations).not.toHaveBeenCalled();
        expect(mockRevokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('DELETE /:id (deactivation) still revokes sessions', async () => {
        mockQuery.mockResolvedValue({ rows: [{ id: 'user-2' }] });
        const res = await request(app)
            .delete('/api/users/user-2')
            .set('Authorization', `Bearer ${adminToken}`);
        expect(res.status).toBe(200);
        expect(mockRevokeAllUserSessionsInTransaction).toHaveBeenCalledWith(expect.anything(), 'user-2');
        expect(mockPublishSessionRevocations).toHaveBeenCalledWith(['hash-user-2']);
        expect(mockRevokeAllUserSessions).not.toHaveBeenCalled();
    });
});
