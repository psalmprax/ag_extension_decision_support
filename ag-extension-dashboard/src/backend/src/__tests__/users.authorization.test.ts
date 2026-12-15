import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import { config } from '../config';
import { authorize, UserRole } from '../middleware/authorize';
import { query } from '../services/databaseService';
import { hashToken } from '../services/sessionService';
import usersRouter from '../routes/users';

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
      return query(sql, params);
    }),
  };
  return {
    getPool: jest.fn(() => ({})),
    query,
    withTransaction: jest.fn(async (cb: (client: typeof txClient) => Promise<unknown>) => {
      const wasActive = targetActive;
      const snapshot = structuredClone(sessions);
      try { return await cb(txClient); }
      catch (error) {
        targetActive = wasActive;
        sessions.clear();
        snapshot.forEach((value, key) => sessions.set(key, value));
        throw error;
      }
    }),
  };
});
jest.mock('../services/cacheService', () => ({ getCache: jest.fn(() => null) }));
jest.mock('../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const mockQuery = query as jest.Mock;
const SYSTEM_ADMINS = new Set(['sysadmin']);
const sessions = new Map<string, { userId: string; revoked: boolean }>();
let targetActive: boolean;
let revocationFails: boolean;

function token(userId: string, role: UserRole): string {
  const value = jwt.sign({ userId, email: `${userId}@example.test`, role, jti: randomUUID() }, config.jwt.secret, { expiresIn: '1h' });
  sessions.set(hashToken(value), { userId, revoked: false });
  return value;
}

const app = express();
app.use(express.json());
app.use('/users', usersRouter);
app.get('/protected', cookieParser(), authorize(['admin', 'regional_manager', 'extension_officer', 'farmer']), (req, res) => res.json(req.user));

function revokeUserSessions(userId: unknown) {
  if (revocationFails) throw new Error('Session update unavailable');
  const rows: Array<{ token_hash: string }> = [];
  for (const [hash, session] of sessions) {
    if (session.userId === userId && !session.revoked) {
      session.revoked = true;
      rows.push({ token_hash: hash });
    }
  }
  return { rows, rowCount: rows.length };
}

type Reply = { rows: unknown[]; rowCount: number };
const EMPTY: Reply = { rows: [], rowCount: 0 };
const one = (row: unknown): Reply => ({ rows: [row], rowCount: 1 });

/** The fake database: the first route whose SQL fragment matches answers the statement. */
const SQL_ROUTES: Array<[string, (sql: string, params: unknown[]) => Reply]> = [
  ['WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', (_sql, params) => {
    const rows = (params[0] as string[]).map(id => ({
      id, role: id === 'target' ? 'extension_officer' : 'admin',
      is_active: id === 'target' ? targetActive : true,
      is_system_admin: SYSTEM_ADMINS.has(id), tenant_id: 'org-a', is_demo: false,
    }));
    return { rows, rowCount: rows.length };
  }],
  // System-administrator flag, read from the database on every request.
  ['SELECT is_system_admin FROM users', (_sql, params) => one({ is_system_admin: SYSTEM_ADMINS.has(String(params[0])) })],
  // A regional manager's directory is scoped to the region on their own account.
  ['SELECT region, tenant_id FROM users WHERE id = $1', (_sql, params) => (params[0] === 'manager' ? one({ region: 'Rift Valley', tenant_id: 'org-a' }) : EMPTY)],
  // Guard row loaded before every update or deactivation of a user.
  ['SELECT id, role, is_active, is_system_admin FROM users', (_sql, params) =>
    params[0] === 'target'
      ? one({ id: 'target', role: 'extension_officer', is_active: targetActive, is_system_admin: false })
      : EMPTY],
  ['FROM user_sessions', (_sql, params) => {
    const session = sessions.get(String(params[0]));
    return session
      ? one({ is_revoked: session.revoked, is_active: session.userId !== 'target' || targetActive, expires_at: new Date(Date.now() + 3600000) })
      : EMPTY;
  }],
  ['UPDATE user_sessions', (_sql, params) => revokeUserSessions(params[0])],
  ['INSERT INTO users', (_sql, params) =>
    one({ id: 'created', email: params[0], role: params[4], first_name: params[2], last_name: params[3], is_active: true })],
  ['UPDATE users', (sql, params) => {
    targetActive = sql.includes('is_active = false') ? false : (params.find(p => typeof p === 'boolean') as boolean);
    return one({ id: 'target', is_active: targetActive });
  }],
];

beforeEach(() => {
  targetActive = true;
  revocationFails = false;
  sessions.clear();
  mockQuery.mockReset();
  mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
    const route = SQL_ROUTES.find(([needle]) => sql.includes(needle));
    return route ? route[1](sql, params) : EMPTY;
  });
});

describe('user management with real authorization and session validation', () => {
  const newAdmin = { email: 'new@example.test', password: 'long-test-password', firstName: 'Test', lastName: 'Admin', role: 'admin' };

  it('rejects administrator creation by a regional manager before any insert', async () => {
    const response = await request(app).post('/users').set('Authorization', `Bearer ${token('manager', 'regional_manager')}`).send(newAdmin);
    expect(response.status).toBe(403);
    expect(mockQuery.mock.calls.some(([sql]) => sql.includes('INSERT INTO users'))).toBe(false);
  });

  it.each(['put', 'delete'] as const)('rejects a regional manager attempting to %s another account', async method => {
    const response = await request(app)[method]('/users/target').set('Authorization', `Bearer ${token('manager', 'regional_manager')}`).send({ isActive: false });
    expect(response.status).toBe(403);
    expect(mockQuery.mock.calls.some(([sql]) => sql.includes('UPDATE users'))).toBe(false);
  });

  it('allows a system administrator to create an administrator', async () => {
    const response = await request(app).post('/users').set('Authorization', `Bearer ${token('sysadmin', 'admin')}`).send(newAdmin);
    expect(response.status).toBe(201);
    expect(response.body.data.role).toBe('admin');
  });

  it('refuses administrator creation by an ordinary administrator before any insert', async () => {
    const response = await request(app).post('/users').set('Authorization', `Bearer ${token('admin', 'admin')}`).send(newAdmin);
    expect(response.status).toBe(403);
    expect(mockQuery.mock.calls.some(([sql]) => sql.includes('INSERT INTO users'))).toBe(false);
  });

  it('invalidates both cookie and bearer sessions on deletion', async () => {
    const victim = token('target', 'extension_officer');
    expect((await request(app).get('/protected').set('Cookie', `ag_token=${victim}`)).status).toBe(200);
    const response = await request(app).delete('/users/target').set('Authorization', `Bearer ${token('admin', 'admin')}`);
    expect(response.status).toBe(200);
    expect(sessions.get(hashToken(victim))?.revoked).toBe(true);
    expect((await request(app).get('/protected').set('Authorization', `Bearer ${victim}`)).status).toBe(401);
    expect((await request(app).get('/protected').set('Cookie', `ag_token=${victim}`)).status).toBe(401);
  });

  it.each(['isActive', 'is_active'])('revokes tokens when status is changed through %s, including reactivation', async field => {
    const victim = token('target', 'extension_officer');
    const admin = token('admin', 'admin');
    expect((await request(app).put('/users/target').set('Authorization', `Bearer ${admin}`).send({ [field]: false })).status).toBe(200);
    expect((await request(app).put('/users/target').set('Authorization', `Bearer ${admin}`).send({ [field]: true })).status).toBe(200);
    expect((await request(app).get('/protected').set('Authorization', `Bearer ${victim}`)).status).toBe(401);
  });

  it('denies an already-used session immediately after another replica disables its user', async () => {
    const victim = token('target', 'extension_officer');
    expect((await request(app).get('/protected').set('Authorization', `Bearer ${victim}`)).status).toBe(200);
    targetActive = false;
    expect((await request(app).get('/protected').set('Authorization', `Bearer ${victim}`)).status).toBe(401);
  });

  it('rolls back deactivation when session revocation fails', async () => {
    const victim = token('target', 'extension_officer');
    revocationFails = true;
    expect((await request(app).delete('/users/target').set('Authorization', `Bearer ${token('admin', 'admin')}`)).status).toBe(500);
    expect(targetActive).toBe(true);
    expect((await request(app).get('/protected').set('Authorization', `Bearer ${victim}`)).status).toBe(200);
  });
});

describe('demo accounts in the staff directory', () => {
  const sqlMatching = (needle: string) => mockQuery.mock.calls.map(([sql]) => String(sql)).find(sql => sql.includes(needle));

  it('shows system admins demo accounts only in the explicit demo scope, with their origin flagged', async () => {
    const base = mockQuery.getMockImplementation()!;
    mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) =>
      sql.includes('AS is_demo')
        ? { rows: [{ id: 'demo-1', email: 'demo@agridemo.com', first_name: 'Demo', last_name: 'User', role: 'extension_officer', is_demo: true }], rowCount: 1 }
        : base(sql, params));

    const res = await request(app).get('/users?dataset=demo').set('Authorization', `Bearer ${token('sysadmin', 'admin')}`);
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ email: 'demo@agridemo.com', isDemo: true });
    expect(sqlMatching('AS is_demo')).toContain('WHERE COALESCE(is_demo, false) = $1');
    expect(mockQuery.mock.calls.find(([sql]) => String(sql).includes('AS is_demo'))?.[1]).toEqual([true, 'sysadmin', 'admin', false]);
    expect(sqlMatching('AS is_demo')).toContain('directory_actor.is_system_admin = true');
  });

  it('hides demo accounts from regional managers and scopes them to their own region', async () => {
    const res = await request(app).get('/users').set('Authorization', `Bearer ${token('manager', 'regional_manager')}`);
    expect(res.status).toBe(200);
    expect(sqlMatching('AS is_demo')).toContain('users.region = directory_actor.region');
    expect(sqlMatching('AS is_demo')).toContain('users.tenant_id = directory_actor.tenant_id');
    // Real accounts only, and the region and organisation come from the manager's own account, not the request.
    expect(mockQuery.mock.calls.find(([sql]) => String(sql).includes('AS is_demo'))?.[1]).toEqual([false, 'manager', 'regional_manager', false]);
  });

  it('never offers demo accounts when picking an officer', async () => {
    await request(app).get('/users/role/extension_officer').set('Authorization', `Bearer ${token('admin', 'admin')}`);
    expect(sqlMatching('WHERE role = $1')).toContain('COALESCE(users.is_demo, false) = false');
  });
});
