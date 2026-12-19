import request from 'supertest';
import app from '../app';
import { makeOfficerToken } from './helpers/setupMocks';

// Mock DB
jest.mock('../services/databaseService', () => ({
  initializeDatabase: jest.fn(),
  getPool: jest.fn(() => ({ query: jest.fn() })),
  query: jest.fn(),
  withTransaction: jest.fn(),
}));

jest.mock('../services/cacheService', () => ({
  initializeDatabase: jest.fn(),
  getCache: jest.fn(() => null),
  cacheGet: jest.fn().mockResolvedValue(null),
  cacheSet: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('../middleware/authorize', () => ({
  authorize: () => (
    req: { user?: unknown; headers?: { authorization?: string } },
    res: { status: (code: number) => { json: (body: unknown) => void } },
    next: () => void
  ) => {
    if (!req.headers?.authorization) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }
    req.user = { userId: 'off-1', role: 'extension_officer', email: 'officer@example.com' };
    next();
  },
  optionalAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  UserRole: ['admin', 'regional_manager', 'extension_officer', 'farmer'],
}));

import { query, withTransaction } from '../services/databaseService';
import type { PoolClient } from 'pg';
const mockQuery = query as jest.Mock;

describe('Advisory Workflows API (/api/v1/workflows)', () => {
  let officerToken: string;

  beforeAll(() => {
    officerToken = makeOfficerToken();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    // Model account and session authorization separately from the domain SQL.
    (withTransaction as jest.Mock).mockImplementation(async (fn: (client: PoolClient) => Promise<unknown>) => {
      const client = {
        query: async (sql: string, params?: unknown[]) => {
          if (sql.startsWith('SET LOCAL')) return { rows: [] };
          if (sql.includes('SELECT role, tenant_id FROM users')) {
            return { rows: [{ role: 'extension_officer', tenant_id: 'tenant-1' }] };
          }
          if (sql.includes('SELECT id FROM user_sessions')) return { rows: [{ id: 'session-1' }] };
          return mockQuery(sql, params);
        },
      } as unknown as PoolClient;
      return fn(client);
    });
  });

  it('GET /api/v1/workflows lists workflows with status filter and pagination', async () => {
    const mockWorkflowRow = {
      id: 'wf-1',
      tenant_id: null,
      title: 'Maize Fall Armyworm Protocol',
      description: 'Standard IPM checklist',
      category: 'crop_protection',
      status: 'published',
      version: 2,
      steps_json: [
        { id: 'step-1', type: 'crop_selector', label: 'Select Crop', value: 'Maize' },
      ],
      created_by: 'off-1',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    mockQuery.mockResolvedValueOnce({ rows: [mockWorkflowRow] });

    const res = await request(app)
      .get('/api/v1/workflows?status=published&category=crop_protection')
      .set('Authorization', `Bearer ${officerToken}`)
      .expect(200);
    // An officer only lists their own organisation's protocols.
    const listCall = mockQuery.mock.calls.find(c => String(c[0]).includes('FROM advisory_workflows'));
    expect(String(listCall?.[0])).toContain('actor.id = $3');
    expect(String(listCall?.[0])).toContain('= $4');
    expect(String(listCall?.[0])).toContain('actor.tenant_id = advisory_workflows.tenant_id');
    expect(listCall?.[1]).toEqual(['published', 'crop_protection', 'off-1', 'extension_officer', 50, 0]);
    expect(mockQuery).toHaveBeenCalledTimes(1);

    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].title).toBe('Maize Fall Armyworm Protocol');
    expect(res.body.data[0].stepsJson).toHaveLength(1);
  });

  it('POST /api/v1/workflows creates a new workflow in draft status', async () => {
    const newWorkflow = {
      id: 'wf-2',
      tenant_id: null,
      title: 'Acidic Soil Remediation Protocol',
      description: 'Lime calculation advisory workflow',
      category: 'soil_health',
      status: 'draft',
      version: 1,
      steps_json: [
        { id: 's1', type: 'soil_ph', label: 'Soil pH Gate', config: { targetPh: 6.5 } },
      ],
      created_by: 'off-1',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    mockQuery.mockResolvedValueOnce({ rows: [newWorkflow] });

    const res = await request(app)
      .post('/api/v1/workflows')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        title: 'Acidic Soil Remediation Protocol',
        description: 'Lime calculation advisory workflow',
        category: 'soil_health',
        stepsJson: [
          { id: 's1', type: 'soil_ph', label: 'Soil pH Gate', config: { targetPh: 6.5 } },
        ],
      })
      .expect(201);

    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBe('wf-2');
    expect(res.body.data.status).toBe('draft');
  });

  it('GET /api/v1/workflows/:id returns 404 when workflow does not exist', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });

    const res = await request(app)
      .get('/api/v1/workflows/non-existent-id')
      .set('Authorization', `Bearer ${officerToken}`)
      .expect(404);

    expect(res.body.success).toBe(false);
  });

  it('PUT /api/v1/workflows/:id updates existing workflow', async () => {
    const existing = {
      id: 'wf-1',
      title: 'Old Title',
      description: 'Old Desc',
      category: 'general',
      status: 'draft',
      version: 1,
      steps_json: [],
    };

    const updated = {
      ...existing,
      title: 'Updated Title',
      version: 2,
      steps_json: [{ id: 's1', type: 'dosage' }],
    };

    mockQuery
      .mockResolvedValueOnce({ rows: [updated] }); // atomic UPDATE

    const res = await request(app)
      .put('/api/v1/workflows/wf-1')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({
        title: 'Updated Title',
        expectedVersion: 1,
        stepsJson: [{ id: 's1', type: 'dosage' }],
      })
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(res.body.data.title).toBe('Updated Title');
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0]?.[0]).toContain('actor.tenant_id = advisory_workflows.tenant_id');
    expect(mockQuery.mock.calls[0]?.[0]).toContain('version = $7');
    expect(mockQuery.mock.calls[0]?.[0]).toContain('actor.id = $8');
    expect(mockQuery.mock.calls[0]?.[0]).toContain('= $9');
    expect(mockQuery.mock.calls[0]?.[1]).toEqual(['wf-1', 'Updated Title', null, null, null,
      JSON.stringify([{ id: 's1', type: 'dosage' }]), 1, 'off-1', 'extension_officer']);
  });

  it('POST /api/v1/workflows/:id/publish bumps version and marks published', async () => {
    const published = {
      id: 'wf-1',
      title: 'Field Protocol',
      category: 'general',
      status: 'published',
      version: 2,
      steps_json: [],
      updated_at: new Date().toISOString(),
    };

    mockQuery.mockResolvedValueOnce({ rows: [published] });

    const res = await request(app)
      .post('/api/v1/workflows/wf-1/publish')
      .set('Authorization', `Bearer ${officerToken}`)
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('published');
    expect(res.body.data.version).toBe(2);
  });

  it('atomically publishes the edited snapshot with a tenant predicate', async () => {
    const snapshot = { title: 'Edited field protocol', description: 'Updated', category: 'general',
      stepsJson: [{ id: 'step-1', type: 'dosage' }] };
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'wf-1', title: snapshot.title, description: snapshot.description,
      category: snapshot.category, status: 'published', version: 3, steps_json: snapshot.stepsJson }] });

    const res = await request(app).post('/api/v1/workflows/wf-1/publish')
      .set('Authorization', `Bearer ${officerToken}`).send(snapshot).expect(200);

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQuery.mock.calls[0]!;
    expect(sql).toContain('SET title = $2');
    expect(sql).toContain("status = 'published', version = version + 1");
    expect(sql).toContain('actor.tenant_id = advisory_workflows.tenant_id');
    expect(sql).toContain('version = $6');
    expect(sql).toContain('actor.id = $7');
    expect(sql).toContain('= $8');
    expect(params).toEqual(['wf-1', snapshot.title, snapshot.description, snapshot.category,
      JSON.stringify(snapshot.stepsJson), null, 'off-1', 'extension_officer']);
    expect(res.body.data).toMatchObject({ title: snapshot.title, stepsJson: snapshot.stepsJson, version: 3 });
  });

  it('rejects a partial publication snapshot without writing', async () => {
    await request(app).post('/api/v1/workflows/wf-1/publish')
      .set('Authorization', `Bearer ${officerToken}`).send({ title: 'Partial edit' }).expect(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('does not publish an edited snapshot outside the caller tenant', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await request(app).post('/api/v1/workflows/wf-1/publish')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ title: 'Edited protocol', description: '', category: 'general', stepsJson: [] }).expect(404);
    expect(mockQuery.mock.calls[0]?.[1]).toContain('off-1');
    expect(mockQuery.mock.calls[0]?.[0]).toContain('actor.tenant_id = advisory_workflows.tenant_id');
  });

  it('refuses a stale or inaccessible versioned draft update without a second write', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await request(app).put('/api/v1/workflows/wf-1')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ title: 'Stale edit', expectedVersion: 2 }).expect(409);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0]?.[0]).toContain('version = $7');
  });

  it('refuses a repeated or stale versioned publication without incrementing again', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await request(app).post('/api/v1/workflows/wf-1/publish')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ expectedVersion: 2 }).expect(409);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0]?.[0]).toContain('version = $2');
    expect(mockQuery.mock.calls[0]?.[1]).toEqual(['wf-1', 2, 'off-1', 'extension_officer']);
  });

  it('rejects invalid version tokens before a database mutation', async () => {
    await request(app).put('/api/v1/workflows/wf-1')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ title: 'Invalid token', expectedVersion: 0 }).expect(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('rejects unversioned deletion for bound browser requests and protects a stale revision', async () => {
    const bound = (r: request.Test) => r.set('Authorization', `Bearer ${officerToken}`).set('X-Workflow-Actor', 'off-1');
    await bound(request(app).delete('/api/v1/workflows/wf-1')).expect(400);
    await bound(request(app).delete('/api/v1/workflows/wf-1')).set('X-Workflow-Version', '1e2').expect(400);
    expect(mockQuery).not.toHaveBeenCalled();
    await bound(request(app).delete('/api/v1/workflows/wf-1')).set('X-Workflow-Version', '2').expect(400);
    mockQuery.mockResolvedValueOnce({ rows: [{ created_by: 'off-1' }] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
    await bound(request(app).delete('/api/v1/workflows/wf-1')).set('X-Workflow-Version', '2')
      .set('X-Workflow-Request-Key', 'e0f7d8d0-7021-4aba-8e0d-115bd120ed82').expect(409);
    expect(mockQuery.mock.calls[1]?.[0]).toContain('version = $2');
    expect(mockQuery.mock.calls[1]?.[1]).toEqual(['wf-1', 2, 'off-1', 'extension_officer']);
  });

  it('strict write rollout rejects unkeyed legacy requests before database access', async () => {
    const previous = process.env.REQUIRE_VERSIONED_WORKFLOW_WRITES;
    process.env.REQUIRE_VERSIONED_WORKFLOW_WRITES = 'true';
    try {
      const signed = (r: request.Test) => r.set('Authorization', `Bearer ${officerToken}`);
      await signed(request(app).post('/api/v1/workflows')).send({ title: 'Unkeyed' }).expect(400);
      await signed(request(app).put('/api/v1/workflows/wf-1')).send({ title: 'Unkeyed', expectedVersion: 1 }).expect(400);
      await signed(request(app).post('/api/v1/workflows/wf-1/publish')).send({ expectedVersion: 1 }).expect(400);
      await signed(request(app).delete('/api/v1/workflows/wf-1')).expect(400);
      expect(mockQuery).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.REQUIRE_VERSIONED_WORKFLOW_WRITES;
      else process.env.REQUIRE_VERSIONED_WORKFLOW_WRITES = previous;
    }
  });

  it('refuses to list protocols without a signed-in staff member', async () => {
    await request(app).get('/api/v1/workflows').expect(401);
  });
});
