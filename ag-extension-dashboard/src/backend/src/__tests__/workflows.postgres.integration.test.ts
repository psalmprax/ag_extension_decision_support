import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import workflows from '../routes/workflows';
import { query, withTransaction } from '../services/databaseService';
import type { PoolClient } from 'pg';

jest.mock('../services/databaseService', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../middleware/authorize', () => ({
  authorize: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = {
      userId: req.get('x-test-actor') ?? '',
      role: 'extension_officer',
      email: 'workflow-test@example.invalid',
    };
    next();
  },
}));

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const schema = 'workflow_route_test_' + process.pid;
const actor = randomUUID();
const other = randomUUID();
const tenant = randomUUID();
const otherTenant = randomUUID();
const workflow = randomUUID();
const foreign = randomUUID();
const mockQuery = query as jest.Mock;
const app = express();
app.use(express.json());
app.use('/workflows', workflows);

(url ? describe : describe.skip)('advisory workflow route SQL on migrated PostgreSQL', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 5000,
      options: '-c search_path=' + schema + ',public -c statement_timeout=5000' });
    await pool.query('CREATE SCHEMA ' + schema);
    // Exact migrated column types/defaults, isolated from real user records.
    await pool.query('CREATE TABLE users (LIKE public.users INCLUDING DEFAULTS INCLUDING INDEXES)');
    await pool.query('CREATE TABLE advisory_workflows (LIKE public.advisory_workflows INCLUDING DEFAULTS INCLUDING INDEXES)');
    await pool.query('CREATE TABLE user_sessions (LIKE public.user_sessions INCLUDING DEFAULTS INCLUDING INDEXES)');
    await pool.query('CREATE TABLE advisory_workflow_write_identities (LIKE public.advisory_workflow_write_identities INCLUDING ALL)');
    await pool.query('ALTER TABLE advisory_workflow_write_identities ADD FOREIGN KEY (workflow_id) REFERENCES advisory_workflows(id) ON DELETE SET NULL');
    await pool.query(`INSERT INTO users (id,email,password_hash,first_name,last_name,role,tenant_id,is_active,is_demo)
      VALUES ($1,'actor@example.invalid','synthetic','Test','Actor','extension_officer',$2,true,false),
             ($3,'other@example.invalid','synthetic','Test','Other','extension_officer',$4,true,false)`,
    [actor, tenant, other, otherTenant]);
    mockQuery.mockImplementation((sql: string, params: unknown[]) => pool.query(sql, params));
    (withTransaction as jest.Mock).mockImplementation(async (fn: (client: PoolClient) => Promise<unknown>) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    });
  }, 20000);

  beforeEach(async () => {
    await pool.query('UPDATE users SET is_active=true,is_demo=false,role=\'extension_officer\' WHERE id=$1', [actor]);
    await pool.query('DELETE FROM user_sessions');
    await pool.query('DELETE FROM advisory_workflow_write_identities');
    await pool.query('DELETE FROM advisory_workflows');
    await pool.query(`INSERT INTO advisory_workflows (id,tenant_id,title,description,category,status,version,steps_json,created_by)
      VALUES ($1,$2,'Original','Keep this','general','draft',1,'[]',$3),
             ($4,$5,'Foreign','Other','general','draft',1,'[]',$6)`, [workflow, tenant, actor, foreign, otherTenant, other]);
  });

  afterAll(async () => {
    if (!pool) return;
    try { await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
    finally { await pool.end(); }
  });

  it('executes actual list, get, create and delete SQL with current scope', async () => {
    const list = await request(app).get('/workflows?status=draft&category=general').set('x-test-actor', actor).expect(200);
    expect(list.headers['cache-control']).toBe('no-store');
    expect(list.body.data.map((row: { id: string }) => row.id)).toEqual([workflow]);
    await request(app).get('/workflows/' + foreign).set('x-test-actor', actor).expect(404);
    const detail = await request(app).get('/workflows/' + workflow).set('x-test-actor', actor).expect(200);
    expect(detail.headers['cache-control']).toBe('no-store');
    const created = await request(app).post('/workflows').set('x-test-actor', actor)
      .send({ title: 'Created protocol' }).expect(201);
    expect(created.body.data.tenantId).toBe(tenant);
    await request(app).delete('/workflows/' + foreign).set('x-test-actor', actor).expect(404);
    await request(app).delete('/workflows/' + created.body.data.id).set('x-test-actor', actor).expect(200);
  });

  it('accepts exactly one of two concurrent mutations of the same version', async () => {
    const [save, publish] = await Promise.all([
      request(app).put('/workflows/' + workflow).set('x-test-actor', actor)
        .send({ title: 'Draft edit', expectedVersion: 1 }),
      request(app).post('/workflows/' + workflow + '/publish').set('x-test-actor', actor)
        .send({ title: 'Publish edit', description: 'Published description', category: 'general',
          stepsJson: [{ id: 'step-1' }], expectedVersion: 1 }),
    ]);
    expect([save.status, publish.status].sort()).toEqual([200, 409]);
    const row = (await pool.query('SELECT title,description,status,version,steps_json FROM advisory_workflows WHERE id=$1', [workflow])).rows[0];
    expect(row.version).toBe(2);
    if (save.status === 200) {
      expect(row).toMatchObject({ title: 'Draft edit', description: 'Keep this', status: 'draft', steps_json: [] });
    } else {
      expect(row).toMatchObject({ title: 'Publish edit', description: 'Published description', status: 'published',
        steps_json: [{ id: 'step-1' }] });
    }
  });

  it('rechecks the presented database session before keyed mutations and replay', async () => {
    const token = randomUUID();
    const hash = createHash('sha256').update(token).digest('hex');
    const key = randomUUID();
    const write = () => request(app).post('/workflows').set('x-test-actor', actor)
      .set('Authorization', 'Bearer ' + token).send({ title: 'Session-bound protocol', requestKey: key });
    await write().expect(403);
    await pool.query(`INSERT INTO user_sessions (user_id, token_hash, expires_at, is_revoked)
      VALUES ($1,$2,NOW()+INTERVAL '1 hour',false)`, [other, hash]);
    await write().expect(403);
    await pool.query('UPDATE user_sessions SET user_id=$1 WHERE token_hash=$2', [actor, hash]);
    await write().expect(201);
    await pool.query('UPDATE user_sessions SET is_revoked=true WHERE token_hash=$1', [hash]);
    await write().expect(403);
    await pool.query("UPDATE user_sessions SET is_revoked=false,expires_at=NOW()-INTERVAL '1 minute' WHERE token_hash=$1", [hash]);
    await write().expect(403);
    expect((await pool.query("SELECT count(*)::int AS n FROM advisory_workflows WHERE title='Session-bound protocol'")).rows[0].n).toBe(1);
  });

  it('rechecks sessions for legacy writes, deletion and read-only receipts', async () => {
    const token = randomUUID();
    const hash = createHash('sha256').update(token).digest('hex');
    const key = randomUUID();
    await request(app).post('/workflows').set('x-test-actor', actor)
      .send({ title: 'Receipt protocol', requestKey: key }).expect(201);
    const bound = (r: request.Test) => r.set('x-test-actor', actor).set('Authorization', 'Bearer ' + token);
    const create = () => bound(request(app).post('/workflows')).send({ title: 'Legacy protocol' });
    const update = () => bound(request(app).put('/workflows/' + workflow)).send({ title: 'Legacy edit', expectedVersion: 1 });
    const publish = () => bound(request(app).post('/workflows/' + workflow + '/publish')).send({ expectedVersion: 2 });
    const remove = () => bound(request(app).delete('/workflows/' + workflow));
    const receipt = () => bound(request(app).post('/workflows/write-receipt')).send({ requestKey: key });
    await create().expect(403);
    await update().expect(409);
    await publish().expect(409);
    await remove().expect(404);
    await receipt().expect(404);
    await pool.query(`INSERT INTO user_sessions (user_id, token_hash, expires_at, is_revoked)
      VALUES ($1,$2,NOW()+INTERVAL '1 hour',false)`, [actor, hash]);
    await create().expect(201);
    await update().expect(200);
    await receipt().expect(200);
    await pool.query('UPDATE user_sessions SET is_revoked=true WHERE token_hash=$1', [hash]);
    await create().expect(403);
    await publish().expect(409);
    await remove().expect(404);
    await receipt().expect(404);
    const row = (await pool.query('SELECT title,version,status FROM advisory_workflows WHERE id=$1', [workflow])).rows[0];
    expect(row).toEqual({ title: 'Legacy edit', version: 2, status: 'draft' });
    await pool.query('UPDATE user_sessions SET is_revoked=false WHERE token_hash=$1', [hash]);
    await publish().expect(200);
    await remove().expect(200);
  });

  it('replays a concurrent keyed creation once and refuses different content or deleted receipts', async () => {
    const requestKey = randomUUID();
    const send = (title: string) => request(app).post('/workflows').set('x-test-actor', actor).send({ title, requestKey });
    const [a, b] = await Promise.all([send('Keyed protocol'), send('Keyed protocol')]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.data.id).toBe(b.body.data.id);
    expect((await pool.query("SELECT count(*)::int AS n FROM advisory_workflows WHERE title='Keyed protocol'")).rows[0].n).toBe(1);
    await send('Different protocol').expect(409);
    await request(app).delete('/workflows/' + a.body.data.id).set('x-test-actor', actor).expect(200);
    await send('Keyed protocol').expect(409);
  });

  it('replays a keyed publish only while its exact revision and authorization remain current', async () => {
    const requestKey = randomUUID();
    const send = () => request(app).post('/workflows/' + workflow + '/publish').set('x-test-actor', actor)
      .send({ requestKey, expectedVersion: 1 });
    const first = await send().expect(200);
    const retry = await send().expect(200);
    expect(retry.body.data).toEqual(first.body.data);
    expect(first.body.data.version).toBe(2);
    await request(app).put('/workflows/' + workflow).set('x-test-actor', actor)
      .send({ expectedVersion: 2, title: 'New revision' }).expect(200);
    await send().expect(409);
    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [actor]);
    await send().expect(409);
  });

  it('recovers only a current committed receipt without replaying the mutation or returning content', async () => {
    const requestKey = randomUUID();
    const lookup = (principal: string, key = requestKey) => request(app).post('/workflows/write-receipt')
      .set('x-test-actor', principal).send({ requestKey: key });
    await lookup(actor).expect(404);
    const created = await request(app).post('/workflows').set('x-test-actor', actor)
      .send({ title: 'Private protocol', requestKey }).expect(201);
    const receipt = await lookup(actor).expect(200);
    expect(receipt.headers['cache-control']).toBe('no-store');
    expect(receipt.body.data).toEqual({ id: created.body.data.id, version: 1, status: 'draft' });
    await lookup(other).expect(404);
    await lookup(actor, randomUUID()).expect(404);
    expect((await pool.query("SELECT count(*)::int AS n FROM advisory_workflows WHERE title='Private protocol'")).rows[0].n).toBe(1);
    await request(app).put('/workflows/' + created.body.data.id).set('x-test-actor', actor)
      .send({ expectedVersion: 1, title: 'Changed protocol' }).expect(200);
    await lookup(actor).expect(404);
  });

  it('retires an unknown key before a delayed write and keeps retirement idempotent', async () => {
    const requestKey = randomUUID();
    const settle = () => request(app).post('/workflows/write-receipt').set('x-test-actor', actor)
      .send({ requestKey, settle: true });
    expect((await settle().expect(200)).body.data).toEqual({ resolution: 'settled' });
    await request(app).post('/workflows').set('x-test-actor', actor).send({ title: 'Late create', requestKey }).expect(409);
    expect((await settle().expect(200)).body.data).toEqual({ resolution: 'settled' });
    expect((await pool.query("SELECT count(*)::int AS n FROM advisory_workflows WHERE title='Late create'")).rows[0].n).toBe(0);
  });

  it('serializes competing settlement and creation using the same request identity', async () => {
    const requestKey = randomUUID();
    const [write, settlement] = await Promise.all([
      request(app).post('/workflows').set('x-test-actor', actor).send({ title: 'Racing create', requestKey }),
      request(app).post('/workflows/write-receipt').set('x-test-actor', actor).send({ requestKey, settle: true }),
    ]);
    expect(settlement.status).toBe(200);
    expect([201, 409]).toContain(write.status);
    if (write.status === 201) {
      expect(settlement.body.data).toEqual({ id: write.body.data.id, version: 1, status: 'draft' });
    } else {
      expect(settlement.body.data).toEqual({ resolution: 'settled' });
    }
    const count = (await pool.query("SELECT count(*)::int AS n FROM advisory_workflows WHERE title='Racing create'")).rows[0].n;
    expect(count).toBe(write.status === 201 ? 1 : 0);
  });

  it('settles an obsolete committed key without exposing a different revision or allowing replay', async () => {
    const requestKey = randomUUID();
    const created = await request(app).post('/workflows').set('x-test-actor', actor)
      .send({ title: 'Committed create', requestKey }).expect(201);
    await request(app).put('/workflows/' + created.body.data.id).set('x-test-actor', actor)
      .send({ title: 'New revision', expectedVersion: 1 }).expect(200);
    const settled = await request(app).post('/workflows/write-receipt').set('x-test-actor', actor)
      .send({ requestKey, settle: true }).expect(200);
    expect(settled.body.data).toEqual({ resolution: 'settled' });
    await request(app).post('/workflows').set('x-test-actor', actor).send({ title: 'Committed create', requestKey }).expect(409);
  });

  it('does not retire a key under an inactive or stale tenant binding', async () => {
    const requestKey = randomUUID();
    const settle = () => request(app).post('/workflows/write-receipt').set('x-test-actor', actor)
      .set('X-Workflow-Tenant', tenant).send({ requestKey, settle: true });
    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [actor]);
    await settle().expect(404);
    await pool.query('UPDATE users SET is_active=true,tenant_id=$2 WHERE id=$1', [actor, otherTenant]);
    try { await settle().expect(409); }
    finally { await pool.query('UPDATE users SET tenant_id=$2 WHERE id=$1', [actor, tenant]); }
    await request(app).post('/workflows').set('x-test-actor', actor).send({ title: 'Authorized create', requestKey }).expect(201);
  });

  it('withholds committed receipt metadata after revocation, tenant change or deletion', async () => {
    const requestKey = randomUUID();
    const lookup = () => request(app).post('/workflows/write-receipt').set('x-test-actor', actor).send({ requestKey });
    await request(app).post('/workflows/' + workflow + '/publish').set('x-test-actor', actor)
      .send({ expectedVersion: 1, requestKey }).expect(200);
    expect((await lookup().expect(200)).body.data).toEqual({ id: workflow, version: 2, status: 'published' });
    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [actor]);
    await lookup().expect(404);
    await pool.query('UPDATE users SET is_active=true,is_demo=true WHERE id=$1', [actor]);
    await lookup().expect(404);
    await pool.query('UPDATE users SET is_demo=false,tenant_id=$2 WHERE id=$1', [actor, otherTenant]);
    try {
      await lookup().expect(404);
    } finally {
      await pool.query('UPDATE users SET tenant_id=$2 WHERE id=$1', [actor, tenant]);
    }
    await request(app).delete('/workflows/' + workflow).set('x-test-actor', actor).expect(200);
    await lookup().expect(404);
  });

  it('rejects a browser retry bound to a different authenticated actor before creating or reading', async () => {
    await request(app).post('/workflows').set('x-test-actor', other).set('X-Workflow-Actor', actor)
      .send({ title: 'Wrong account', requestKey: randomUUID() }).expect(409);
    await request(app).get('/workflows').set('x-test-actor', other).set('X-Workflow-Actor', actor).expect(409);
    expect((await pool.query("SELECT count(*)::int AS n FROM advisory_workflows WHERE title='Wrong account'")).rows[0].n).toBe(0);
    await request(app).get('/workflows').set('x-test-actor', actor).set('X-Workflow-Actor', actor).expect(200);
  });

  it('requires keys and revisions from bound browser writers before mutation', async () => {
    const bound = (r: request.Test) => r.set('x-test-actor', actor).set('X-Workflow-Actor', actor);
    await bound(request(app).post('/workflows')).send({ title: 'Unkeyed' }).expect(400);
    await bound(request(app).put('/workflows/' + workflow)).send({ title: 'Unkeyed', expectedVersion: 1 }).expect(400);
    await bound(request(app).post('/workflows/' + workflow + '/publish')).send({ requestKey: randomUUID() }).expect(400);
    expect((await pool.query('SELECT title,version FROM advisory_workflows WHERE id=$1', [workflow])).rows[0])
      .toEqual({ title: 'Original', version: 1 });
  });

  it('can require keys and revisions from every client during strict rollout', async () => {
    const previous = process.env.REQUIRE_VERSIONED_WORKFLOW_WRITES;
    process.env.REQUIRE_VERSIONED_WORKFLOW_WRITES = 'true';
    try {
      const signed = (r: request.Test) => r.set('x-test-actor', actor);
      await signed(request(app).post('/workflows')).send({ title: 'Unkeyed' }).expect(400);
      await signed(request(app).put('/workflows/' + workflow)).send({ title: 'Unkeyed', expectedVersion: 1 }).expect(400);
      await signed(request(app).post('/workflows/' + workflow + '/publish')).send({ expectedVersion: 1 }).expect(400);
      await signed(request(app).delete('/workflows/' + workflow)).expect(400);
      await signed(request(app).delete('/workflows/' + workflow)).set('X-Workflow-Version', '2').set('X-Workflow-Request-Key', randomUUID()).expect(409);
      await signed(request(app).delete('/workflows/' + workflow)).set('X-Workflow-Version', '1').set('X-Workflow-Request-Key', randomUUID()).expect(200);
    } finally {
      if (previous === undefined) delete process.env.REQUIRE_VERSIONED_WORKFLOW_WRITES;
      else process.env.REQUIRE_VERSIONED_WORKFLOW_WRITES = previous;
    }
  });

  it('accepts current tenant bindings across filtered lists, receipt reads and versioned writes', async () => {
    const bound = (r: request.Test) => r.set('x-test-actor', actor)
      .set('X-Workflow-Actor', actor).set('X-Workflow-Tenant', tenant).set('X-Workflow-Role', 'extension_officer');
    const created = await bound(request(app).post('/workflows')).send({
      title: 'Scoped protocol', requestKey: randomUUID(),
    }).expect(201);
    const id = created.body.data.id;
    const listed = await bound(request(app).get('/workflows?status=draft&category=general&limit=10&offset=0')).expect(200);
    expect(listed.body.data.map((row: { id: string }) => row.id)).toContain(id);
    expect(listed.body.data.map((row: { id: string }) => row.id)).not.toContain(foreign);
    await bound(request(app).get('/workflows/' + id)).expect(200);
    const updateKey = randomUUID();
    await bound(request(app).put('/workflows/' + id)).send({
      title: 'Scoped revision', expectedVersion: 1, requestKey: updateKey,
    }).expect(200);
    const receipt = await bound(request(app).post('/workflows/write-receipt')).send({ requestKey: updateKey }).expect(200);
    expect(receipt.body.data).toEqual({ id, version: 2, status: 'draft' });
    await bound(request(app).post('/workflows/' + id + '/publish')).send({
      expectedVersion: 2, requestKey: randomUUID(),
    }).expect(200);
    await bound(request(app).post('/workflows/write-receipt')).send({ requestKey: updateKey }).expect(404);
    await bound(request(app).delete('/workflows/' + id)).expect(400);
    await bound(request(app).delete('/workflows/' + id)).set('X-Workflow-Version', '2').set('X-Workflow-Request-Key', randomUUID()).expect(409);
    const deleteKey = randomUUID();
    const remove = (version: string) => bound(request(app).delete('/workflows/' + id))
      .set('X-Workflow-Version', version).set('X-Workflow-Request-Key', deleteKey);
    await Promise.all([remove('3').expect(200), remove('3').expect(200)]);
    await remove('2').expect(409);
  });

  it('refuses old tenant and role bindings even for the same actor', async () => {
    const bound = (r: request.Test, tenantId = tenant, role = 'extension_officer') => r.set('x-test-actor', actor)
      .set('X-Workflow-Actor', actor).set('X-Workflow-Tenant', tenantId).set('X-Workflow-Role', role);
    await bound(request(app).get('/workflows'), tenant, 'admin').expect(409);
    await pool.query('UPDATE users SET tenant_id=$2 WHERE id=$1', [actor, otherTenant]);
    try {
      await bound(request(app).post('/workflows')).send({ title: 'Wrong tenant', requestKey: randomUUID() }).expect(409);
      const list = await bound(request(app).get('/workflows')).expect(200);
      expect(list.body.data).toEqual([]);
      await bound(request(app).get('/workflows/' + foreign)).expect(404);
      await bound(request(app).put('/workflows/' + foreign))
        .send({ title: 'Wrong tenant', requestKey: randomUUID(), expectedVersion: 1 }).expect(409);
      expect((await pool.query("SELECT count(*)::int AS n FROM advisory_workflows WHERE title='Wrong tenant'")).rows[0].n).toBe(0);
    } finally { await pool.query('UPDATE users SET tenant_id=$2 WHERE id=$1', [actor, tenant]); }
  });

  it.each(['inactive', 'changed-role', 'demo', 'foreign-tenant'] as const)('rejects unauthorized writes: %s', async mode => {
    if (mode === 'inactive') await pool.query('UPDATE users SET is_active=false WHERE id=$1', [actor]);
    if (mode === 'changed-role') await pool.query("UPDATE users SET role='farmer' WHERE id=$1", [actor]);
    if (mode === 'demo') await pool.query('UPDATE users SET is_demo=true WHERE id=$1', [actor]);
    if (mode === 'foreign-tenant') await pool.query('UPDATE users SET tenant_id=$2 WHERE id=$1', [actor, otherTenant]);
    try {
      await request(app).put('/workflows/' + workflow).set('x-test-actor', actor)
        .send({ title: 'Forbidden', expectedVersion: 1 }).expect(409);
      await request(app).post('/workflows/' + workflow + '/publish').set('x-test-actor', actor)
        .send({ expectedVersion: 1 }).expect(409);
      await request(app).delete('/workflows/' + workflow).set('x-test-actor', actor).expect(404);
      if (mode !== 'demo') await request(app).get('/workflows/' + workflow).set('x-test-actor', actor).expect(404);
      const row = (await pool.query('SELECT title,version FROM advisory_workflows WHERE id=$1', [workflow])).rows[0];
      expect(row).toEqual({ title: 'Original', version: 1 });
    } finally {
      await pool.query('UPDATE users SET tenant_id=$2 WHERE id=$1', [actor, tenant]);
    }
  });
});
