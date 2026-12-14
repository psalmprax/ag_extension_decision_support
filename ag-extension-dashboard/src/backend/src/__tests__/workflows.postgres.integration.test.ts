import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import workflows from '../routes/workflows';
import { query } from '../services/databaseService';

jest.mock('../services/databaseService', () => ({ query: jest.fn() }));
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
    await pool.query(`INSERT INTO users (id,email,password_hash,first_name,last_name,role,tenant_id,is_active,is_demo)
      VALUES ($1,'actor@example.invalid','synthetic','Test','Actor','extension_officer',$2,true,false),
             ($3,'other@example.invalid','synthetic','Test','Other','extension_officer',$4,true,false)`,
    [actor, tenant, other, otherTenant]);
    mockQuery.mockImplementation((sql: string, params: unknown[]) => pool.query(sql, params));
  }, 20000);

  beforeEach(async () => {
    await pool.query('UPDATE users SET is_active=true,is_demo=false,role=\'extension_officer\' WHERE id=$1', [actor]);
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
    expect(list.body.data.map((row: { id: string }) => row.id)).toEqual([workflow]);
    await request(app).get('/workflows/' + foreign).set('x-test-actor', actor).expect(404);
    await request(app).get('/workflows/' + workflow).set('x-test-actor', actor).expect(200);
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
