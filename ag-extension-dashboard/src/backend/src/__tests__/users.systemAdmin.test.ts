import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'crypto';
import { config } from '@/config';
import { query } from '@/services/databaseService';
import { hashToken } from '@/services/sessionService';
import usersRouter from '@/routes/users';
import { mapUserPublicRow } from '@/types/dtos/billing';
import type { UserPublicRow } from '@/types/rowTypes';

jest.mock('@/services/databaseService', () => {
  const query = jest.fn();
  const txClient = {
    query: jest.fn((sql: string, params?: unknown[]) => query(sql, params)),
  };
  return {
    getPool: jest.fn(() => ({})),
    query,
    withTransaction: jest.fn(async (cb: (client: typeof txClient) => Promise<unknown>) => cb(txClient)),
  };
});
jest.mock('@/services/cacheService', () => ({ getCache: jest.fn(() => null) }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockQuery = query as jest.Mock;
const FUTURE = new Date(Date.now() + 86_400_000).toISOString();

/** A user row as stored: the public columns plus the organisation the scoping reads. */
type StoredUser = UserPublicRow & { tenant_id?: string | null };

interface FakeState {
  sessions: Map<string, { userId: string; revoked: boolean }>;
  users: Map<string, StoredUser>;
  inserted: UserPublicRow[];
}

interface FakeReply {
  rows: unknown[];
  rowCount: number;
}

const EMPTY: FakeReply = { rows: [], rowCount: 0 };

function createState(): FakeState {
  return { sessions: new Map(), users: new Map(), inserted: [] };
}

function userRow(overrides: Partial<StoredUser> = {}): StoredUser {
  return {
    id: 'u-1',
    email: 'user@example.org',
    first_name: 'Test',
    last_name: 'User',
    role: 'farmer',
    region: 'Rift Valley',
    country: 'Kenya',
    phone: null,
    is_active: true,
    preferred_language: null,
    avatar_url: null,
    last_login: null,
    is_demo: false,
    is_system_admin: false,
    tenant_id: 'org-a',
    ...overrides,
  };
}

/**
 * Honour the `role = $n`, `region = $n` and `tenant_id = $n` predicates so the scoping
 * assertions exercise the route's filters, not a fake that returns everything. As in SQL,
 * a NULL on either side matches nothing.
 */
function scopedUsers(sql: string, values: unknown[], users: StoredUser[]): StoredUser[] {
  const bound = (pattern: RegExp) => {
    const match = sql.split('AND EXISTS (')[0]!.match(pattern);
    return match ? { value: values[Number(match[1]) - 1] } : null;
  };
  const role = bound(/\brole = \$(\d+)/);
  const region = bound(/region = \$(\d+)/);
  const tenant = bound(/tenant_id = \$(\d+)/);
  const actor = sql.includes('users directory_actor') ? state.users.get(String(values[1])) : undefined;
  const visible = (user: StoredUser) => {
    if (!sql.includes('users directory_actor')) return true;
    if (!actor || actor.role !== values[2] || actor.is_active !== true || actor.is_demo || values[3]) return false;
    if (actor.role === 'admin' && actor.is_system_admin) return true;
    return actor.tenant_id != null && user.tenant_id === actor.tenant_id && !user.is_demo &&
      (actor.role === 'admin' || (actor.role === 'regional_manager' && Boolean(actor.region) && user.region === actor.region));
  };
  return users
    .filter(visible)
    .filter(user => !role || user.role === role.value)
    .filter(user => !region || user.region === region.value)
    .filter(user => !tenant || (user.tenant_id != null && user.tenant_id === tenant.value));
}

function reply(rows: unknown[]): FakeReply {
  return { rows, rowCount: rows.length };
}

/** Applies `col = $n` assignments from an UPDATE ... statement to the stored row. */
function applyUpdate(row: UserPublicRow, sql: string, values: unknown[]): UserPublicRow {
  const start = sql.indexOf('UPDATE users SET') + 'UPDATE users SET'.length;
  const end = sql.indexOf(' WHERE ');
  const setClause = sql.slice(start, end === -1 ? undefined : end);
  const next = { ...row } as Record<string, unknown>;
  for (const assignment of setClause.split(',')) {
    const match = assignment.trim().match(/^(\w+) = \$(\d+)$/);
    if (match) next[match[1]] = values[Number(match[2]) - 1];
  }
  return next as unknown as UserPublicRow;
}

function handleSession(state: FakeState, sql: string, values: unknown[]): FakeReply | null {
  if (sql.includes('FROM user_sessions')) {
    const session = state.sessions.get(String(values[0]));
    return reply(
      session ? [{ is_revoked: session.revoked, is_active: true, expires_at: FUTURE }] : []
    );
  }
  if (!sql.includes('UPDATE user_sessions')) return null;

  const revoked: unknown[] = [];
  for (const [tokenHash, session] of state.sessions) {
    if (session.userId !== values[0] || session.revoked) continue;
    session.revoked = true;
    revoked.push({ token_hash: tokenHash });
  }
  return reply(revoked);
}

function handleSystemAdmin(state: FakeState, sql: string, values: unknown[]): FakeReply | null {
  if (/SELECT is_system_admin FROM users WHERE id = \$1/.test(sql)) {
    const user = state.users.get(String(values[0]));
    return reply(user ? [{ is_system_admin: user.is_system_admin === true }] : []);
  }
  if (sql.includes('COUNT(*)::int AS total')) {
    const total = [...state.users.values()].filter(
      user => user.is_system_admin === true && user.is_active !== false
    ).length;
    return reply([{ total }]);
  }
  if (sql.includes('WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE')) {
    return reply((values[0] as string[]).map(id => state.users.get(id)).filter(Boolean));
  }
  if (!sql.includes('SELECT id, role, is_active, is_system_admin FROM users')) return null;

  const user = state.users.get(String(values[0]));
  return reply(
    user
      ? [
          {
            id: user.id,
            role: user.role,
            is_active: user.is_active,
            is_system_admin: user.is_system_admin,
          },
        ]
      : []
  );
}

function handleUserWrites(state: FakeState, sql: string, values: unknown[]): FakeReply | null {
  if (sql.includes('INSERT INTO users')) {
    const created = userRow({
      id: `u-created-${state.inserted.length + 1}`,
      email: String(values[0]),
      first_name: String(values[2]),
      last_name: String(values[3]),
      role: String(values[4]),
      region: values[5] as string | null,
      country: values[6] as string | null,
      phone: values[7] as string | null,
      tenant_id: values[sql.includes('country, phone') ? 8 : 7] as string | null,
    });
    state.inserted.push(created);
    state.users.set(created.id, created);
    return reply([created]);
  }

  if (sql.includes('UPDATE users SET')) {
    const target = state.users.get(String(values[values.length - 1]));
    if (!target) return EMPTY;
    const updated = applyUpdate(target, sql, values);
    state.users.set(updated.id, updated);
    return reply([updated]);
  }

  if (sql.includes('FROM users WHERE id = $1') || /users\.id = \$1/.test(sql)) {
    const user = state.users.get(String(values[0]));
    return reply(user ? scopedUsers(sql, values, [user]) : []);
  }
  if (sql.includes('FROM users')) {
    return reply(scopedUsers(sql, values, [...state.users.values()]));
  }

  return null;
}

function handle(state: FakeState, text: string, params: unknown[] = []): FakeReply {
  const sql = String(text);
  const values = params ?? [];

  const framing =
    sql.startsWith('SAVEPOINT') ||
    sql.startsWith('RELEASE SAVEPOINT') ||
    sql.startsWith('ROLLBACK TO SAVEPOINT') ||
    sql.includes('pg_advisory_xact_lock');
  if (framing) return EMPTY;

  return (
    handleSession(state, sql, values) ??
    handleSystemAdmin(state, sql, values) ??
    handleUserWrites(state, sql, values) ??
    EMPTY
  );
}

const app = express();
app.use(express.json());
app.use('/users', usersRouter);

let state: FakeState;

beforeEach(() => {
  state = createState();
  mockQuery.mockReset();
  mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) =>
    handle(state, sql, params)
  );
});

function tokenFor(userId: string): string {
  const user = state.users.get(userId);
  if (!user) throw new Error(`Unknown fixture user ${userId}`);
  const token = jwt.sign(
    { userId, email: user.email, role: user.role, jti: randomUUID() },
    config.jwt.secret,
    { expiresIn: '1h' }
  );
  state.sessions.set(hashToken(token), { userId, revoked: false });
  return token;
}

function plainAdmin(): string {
  state.users.set('plain-admin', userRow({ id: 'plain-admin', email: 'plain@example.org', role: 'admin' }));
  return tokenFor('plain-admin');
}

function systemAdmin(): string {
  state.users.set(
    'root',
    userRow({ id: 'root', email: 'root@example.org', role: 'admin', is_system_admin: true })
  );
  return tokenFor('root');
}

describe('System administrator gate on user management', () => {
  it('refuses an ordinary admin creating another admin', async () => {
    const token = plainAdmin();

    const res = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${token}`)
      .send({
        email: 'new-admin@example.org',
        password: 'password123',
        firstName: 'New',
        lastName: 'Admin',
        role: 'admin',
      });

    expect(res.status).toBe(403);
    expect(res.body.errorCode).toBe('SYSTEM_ADMIN_REQUIRED');
    expect(state.inserted).toHaveLength(0);
  });

  it('lets the system administrator create an admin', async () => {
    const token = systemAdmin();

    const res = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${token}`)
      .send({
        email: 'new-admin@example.org',
        password: 'password123',
        firstName: 'New',
        lastName: 'Admin',
        role: 'admin',
      });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ role: 'admin', email: 'new-admin@example.org' });
    expect(state.inserted[0]).toMatchObject({ role: 'admin', is_system_admin: false });
  });

  it('still lets an ordinary admin create non-admin accounts', async () => {
    const token = plainAdmin();

    const res = await request(app)
      .post('/users')
      .set('Authorization', `Bearer ${token}`)
      .send({
        email: 'officer@example.org',
        password: 'password123',
        firstName: 'Field',
        lastName: 'Officer',
        role: 'extension_officer',
      });

    expect(res.status).toBe(201);
    expect(res.body.data.role).toBe('extension_officer');
    expect(state.inserted[0]).toMatchObject({ tenant_id: 'org-a' });
  });

  it('refuses provisioning when the current tenant administrator has no organisation', async () => {
    const auth = { Authorization: `Bearer ${plainAdmin()}` };
    state.users.get('plain-admin')!.tenant_id = null;
    const res = await request(app).post('/users').set(auth).send({
      email: 'unassigned@example.org', password: 'password123', firstName: 'New', lastName: 'Officer', role: 'extension_officer',
    });
    expect(res.status).toBe(403);
    expect(state.inserted).toHaveLength(0);
  });

  it('refuses an ordinary admin promoting an officer to admin', async () => {
    const token = plainAdmin();
    state.users.set(
      'officer',
      userRow({ id: 'officer', email: 'officer@example.org', role: 'extension_officer' })
    );

    const res = await request(app)
      .put('/users/officer')
      .set('Authorization', `Bearer ${token}`)
      .send({ role: 'admin' });

    expect(res.status).toBe(403);
    expect(res.body.errorCode).toBe('SYSTEM_ADMIN_REQUIRED');
    expect(state.users.get('officer')?.role).toBe('extension_officer');
  });

  it('lets the system administrator promote an officer to admin', async () => {
    const token = systemAdmin();
    state.users.set(
      'officer',
      userRow({ id: 'officer', email: 'officer@example.org', role: 'extension_officer' })
    );

    const res = await request(app)
      .put('/users/officer')
      .set('Authorization', `Bearer ${token}`)
      .send({ role: 'admin' });

    expect(res.status).toBe(200);
    expect(res.body.data.role).toBe('admin');
    expect(state.users.get('officer')?.role).toBe('admin');
  });

  it('refuses an ordinary admin deactivating the system administrator', async () => {
    const token = plainAdmin();
    state.users.set(
      'root',
      userRow({ id: 'root', email: 'root@example.org', role: 'admin', is_system_admin: true })
    );

    const res = await request(app)
      .put('/users/root')
      .set('Authorization', `Bearer ${token}`)
      .send({ isActive: false });

    expect(res.status).toBe(403);
    expect(state.users.get('root')?.is_active).toBe(true);
  });

  it('never allows the last active system administrator to be deactivated', async () => {
    const token = systemAdmin();
    state.users.set(
      'second',
      userRow({ id: 'second', email: 'second@example.org', role: 'admin', is_system_admin: true })
    );

    // Two active system admins: deactivating one is allowed.
    const first = await request(app)
      .put('/users/second')
      .set('Authorization', `Bearer ${token}`)
      .send({ isActive: false });
    expect(first.status).toBe(200);
    expect(state.users.get('second')?.is_active).toBe(false);

    // Now only the acting admin is left: the account cannot be deactivated.
    const last = await request(app)
      .delete('/users/root')
      .set('Authorization', `Bearer ${token}`);
    expect(last.status).toBe(400);
    expect(last.body.errorCode).toBe('LAST_SYSTEM_ADMIN');
    expect(state.users.get('root')?.is_active).toBe(true);
  });

  it('exposes the flag on the user directory', async () => {
    const token = systemAdmin();
    state.users.set(
      'officer',
      userRow({ id: 'officer', email: 'officer@example.org', role: 'extension_officer' })
    );

    const res = await request(app).get('/users').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'root', isSystemAdmin: true }),
        expect.objectContaining({ id: 'officer', isSystemAdmin: false }),
      ])
    );
  });

  it('treats a row from before the migration as a non-system admin', () => {
    const legacyRow = userRow();
    delete legacyRow.is_system_admin;

    expect(mapUserPublicRow(legacyRow).isSystemAdmin).toBe(false);
  });
});

describe('Tenant administrator directory scoping', () => {
  it('limits list, detail and picker to the current tenant and fails closed on role revocation', async () => {
    const token = plainAdmin();
    const auth = { Authorization: `Bearer ${token}` };
    state.users.set('mine', userRow({ id: 'mine', role: 'extension_officer' }));
    state.users.set('other', userRow({ id: 'other', role: 'extension_officer', tenant_id: 'org-b' }));
    state.users.set('orphan', userRow({ id: 'orphan', role: 'extension_officer', tenant_id: null }));
    expect((await request(app).get('/users').set(auth)).body.data.map((u: {id:string}) => u.id).sort()).toEqual(['mine','plain-admin']);
    expect((await request(app).get('/users/role/extension_officer').set(auth)).body.data.map((u: {id:string}) => u.id)).toEqual(['mine']);
    expect((await request(app).get('/users/other').set(auth)).status).toBe(404);
    expect((await request(app).get('/users/orphan').set(auth)).status).toBe(404);
    state.users.get('plain-admin')!.role = 'farmer';
    expect((await request(app).get('/users').set(auth)).body.data).toEqual([]);
  });
  it('preserves system administrator cross-tenant directory access', async () => {
    const auth = { Authorization: `Bearer ${systemAdmin()}` };
    state.users.set('other', userRow({ id: 'other', role: 'extension_officer', tenant_id: 'org-b' }));
    expect((await request(app).get('/users/other').set(auth)).status).toBe(200);
    state.users.get('root')!.is_system_admin = false;
    expect((await request(app).get('/users/other').set(auth)).status).toBe(404);
  });
});

describe('Regional manager directory scoping', () => {
  function regionalManager(id: string, region: string, tenant: string | null = 'org-a'): string {
    state.users.set(
      id,
      userRow({ id, email: `${id}@example.org`, role: 'regional_manager', region, tenant_id: tenant })
    );
    return tokenFor(id);
  }

  it('shows a manager no staff of another organisation, even in a region of the same name', async () => {
    const token = regionalManager('rm-nakuru', 'Rift Valley');
    state.users.set('officer-mine', userRow({ id: 'officer-mine', role: 'extension_officer', region: 'Rift Valley' }));
    state.users.set('officer-other-org', userRow({ id: 'officer-other-org', role: 'extension_officer', region: 'Rift Valley', tenant_id: 'org-b' }));
    state.users.set('officer-no-org', userRow({ id: 'officer-no-org', role: 'extension_officer', region: 'Rift Valley', tenant_id: null }));
    const auth = { Authorization: `Bearer ${token}` };

    const list = await request(app).get('/users').set(auth);
    expect((list.body.data as Array<{ id: string }>).map(user => user.id).sort()).toEqual(['officer-mine', 'rm-nakuru']);
    const picker = await request(app).get('/users/role/extension_officer').set(auth);
    expect((picker.body.data as Array<{ id: string }>).map(user => user.id)).toEqual(['officer-mine']);
    expect((await request(app).get('/users/officer-other-org').set(auth)).status).toBe(404);
    expect((await request(app).get('/users/officer-no-org').set(auth)).status).toBe(404);
    expect((await request(app).get('/users/officer-mine').set(auth)).status).toBe(200);
  });

  it('shows a manager with no organisation on record no staff at all', async () => {
    const token = regionalManager('rm-orphan', 'Rift Valley', null);
    state.users.set('officer-no-org', userRow({ id: 'officer-no-org', role: 'extension_officer', region: 'Rift Valley', tenant_id: null }));
    state.users.set('officer-org-a', userRow({ id: 'officer-org-a', role: 'extension_officer', region: 'Rift Valley' }));
    const auth = { Authorization: `Bearer ${token}` };
    expect((await request(app).get('/users').set(auth)).body.data).toEqual([]);
    expect((await request(app).get('/users/role/extension_officer').set(auth)).body.data).toEqual([]);
    expect((await request(app).get('/users/officer-org-a').set(auth)).status).toBe(404);
  });

  it('lists only staff in the manager own region', async () => {
    const token = regionalManager('rm-nakuru', 'Rift Valley');
    state.users.set('officer-rv', userRow({ id: 'officer-rv', region: 'Rift Valley' }));
    state.users.set('officer-nr', userRow({ id: 'officer-nr', region: 'Northern Region' }));
    state.users.set('admin-central', userRow({ id: 'admin-central', role: 'admin', region: 'Central' }));

    const res = await request(app).get('/users').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    const ids = (res.body.data as Array<{ id: string }>).map(user => user.id).sort();
    expect(ids).toEqual(['officer-rv', 'rm-nakuru']);
  });

  it('reports a user from another region as absent', async () => {
    const token = regionalManager('rm-nakuru', 'Rift Valley');
    state.users.set('officer-nr', userRow({ id: 'officer-nr', region: 'Northern Region' }));

    const res = await request(app)
      .get('/users/officer-nr')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  it('offers only same-region officers in the role picker', async () => {
    const token = regionalManager('rm-nakuru', 'Rift Valley');
    state.users.set(
      'officer-rv',
      userRow({ id: 'officer-rv', role: 'extension_officer', region: 'Rift Valley' })
    );
    state.users.set(
      'officer-nr',
      userRow({ id: 'officer-nr', role: 'extension_officer', region: 'Northern Region' })
    );

    const res = await request(app)
      .get('/users/role/extension_officer')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    const ids = (res.body.data as Array<{ id: string }>).map(user => user.id);
    expect(ids).toEqual(['officer-rv']);
  });
});

describe('Tenant mutation isolation', () => {
  it('refuses cross-tenant writes and deactivation without changing the target', async () => {
    const auth = { Authorization: `Bearer ${plainAdmin()}` };
    state.users.set('other', userRow({ id: 'other', tenant_id: 'org-b', role: 'extension_officer' }));
    expect((await request(app).put('/users/other').set(auth).send({ firstName: 'Forbidden' })).status).toBe(404);
    expect((await request(app).delete('/users/other').set(auth)).status).toBe(404);
    expect(state.users.get('other')?.is_active).toBe(true);
    expect(state.users.get('other')?.first_name).not.toBe('Forbidden');
    state.users.get('plain-admin')!.role = 'farmer';
    expect((await request(app).put('/users/plain-admin').set(auth).send({ firstName: 'Forbidden' })).status).toBe(403);
  });
  it('rejects manager links across tenant boundaries even for a system administrator', async () => {
    const auth = { Authorization: `Bearer ${systemAdmin()}` };
    const managerId = '11111111-1111-1111-1111-111111111111';
    state.users.set(managerId, userRow({ id: managerId, role: 'regional_manager', tenant_id: 'org-b' }));
    state.users.set('officer', userRow({ id: 'officer', role: 'extension_officer' }));
    expect((await request(app).put('/users/officer').set(auth).send({ managerId })).status).toBe(400);
    expect(state.users.get('officer')?.manager_id).toBeUndefined();
  });
});

describe('Linking an extension officer to a regional manager', () => {
  const RM_ID = '11111111-1111-1111-1111-111111111111';
  const OTHER_OFFICER_ID = '22222222-2222-2222-2222-222222222222';

  it('links the officer to an active regional manager', async () => {
    const token = plainAdmin();
    state.users.set(
      RM_ID,
      userRow({ id: RM_ID, email: 'rm@example.org', role: 'regional_manager', region: 'Rift Valley' })
    );
    state.users.set('officer', userRow({ id: 'officer', role: 'extension_officer' }));

    const res = await request(app)
      .put('/users/officer')
      .set('Authorization', `Bearer ${token}`)
      .send({ managerId: RM_ID });

    expect(res.status).toBe(200);
    expect(state.users.get('officer')?.manager_id).toBe(RM_ID);
    expect(res.body.data.managerId).toBe(RM_ID);
  });

  it('refuses a manager link that points at a non-manager', async () => {
    const token = plainAdmin();
    state.users.set('officer', userRow({ id: 'officer', role: 'extension_officer' }));
    state.users.set(
      OTHER_OFFICER_ID,
      userRow({ id: OTHER_OFFICER_ID, role: 'extension_officer' })
    );

    const res = await request(app)
      .put('/users/officer')
      .set('Authorization', `Bearer ${token}`)
      .send({ managerId: OTHER_OFFICER_ID });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('active regional manager');
    expect(state.users.get('officer')?.manager_id).toBeUndefined();
  });

  it('refuses a manager link on a non-officer account', async () => {
    const token = plainAdmin();
    state.users.set(RM_ID, userRow({ id: RM_ID, role: 'regional_manager' }));
    state.users.set('farmer', userRow({ id: 'farmer', role: 'farmer' }));

    const res = await request(app)
      .put('/users/farmer')
      .set('Authorization', `Bearer ${token}`)
      .send({ managerId: RM_ID });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Only extension officers');
  });

  it('clears the link when managerId is null', async () => {
    const token = plainAdmin();
    state.users.set(
      'officer',
      userRow({ id: 'officer', role: 'extension_officer', manager_id: 'rm' })
    );

    const res = await request(app)
      .put('/users/officer')
      .set('Authorization', `Bearer ${token}`)
      .send({ managerId: null });

    expect(res.status).toBe(200);
    expect(state.users.get('officer')?.manager_id).toBeNull();
  });
});
