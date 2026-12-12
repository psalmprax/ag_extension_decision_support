import express from 'express';
import request from 'supertest';
import { appendChainedAuditEntry } from '@/services/audit/auditChain';
import { globalAuditMiddleware } from '@/middleware/auditMiddleware';

jest.mock('@/services/audit/auditChain', () => ({
  appendChainedAuditEntry: jest.fn(async () => undefined),
}));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { userId: '00000000-0000-4000-8000-000000000001', role: 'admin' } as typeof req.user;
  next();
});
app.use(globalAuditMiddleware);
app.post('/api/v1/decision-cases/cases/:caseId', (_req, res) => res.status(201).json({ success: true }));

describe('global audit request bodies', () => {
  beforeEach(() => jest.clearAllMocks());

  it('does not persist decision-case narratives in a second global audit entry', async () => {
    await request(app).post('/api/v1/decision-cases/cases/123').send({
      problem: 'private case narrative',
      detail: 'private event detail',
      summary: 'private summary',
      abandonedReason: 'private reason',
    }).expect(201);
    await new Promise(resolve => setImmediate(resolve));

    const [values] = jest.mocked(appendChainedAuditEntry).mock.calls[0] ?? [];
    expect(values?.[10]).toBe('null');
  });
});

describe('which requests the global audit records', () => {
  const officerApp = express();
  officerApp.use(express.json());
  officerApp.use((req, _res, next) => {
    req.user = { userId: '00000000-0000-4000-8000-000000000002', role: 'extension_officer' } as typeof req.user;
    next();
  });
  officerApp.use(globalAuditMiddleware);
  officerApp.post('*', (_req, res) => res.json({ success: true }));

  const recorded = async (path: string) => {
    jest.clearAllMocks();
    await request(officerApp).post(path).send({ ids: ['x'] }).expect(200);
    await new Promise(resolve => setImmediate(resolve));
    return jest.mocked(appendChainedAuditEntry).mock.calls.length;
  };

  it("records an officer's permanent farmer and visit deletes, under either API prefix", async () => {
    for (const path of ['/api/v1/farmers/bulk/delete', '/api/farmers/bulk/delete', '/api/v1/visits/bulk/delete', '/api/visits/bulk/delete']) {
      expect(await recorded(path)).toBe(1);
    }
  });

  it('records sensitive account actions under the /api prefix too', async () => {
    expect(await recorded('/api/users/me/delete')).toBe(1);
  });

  it("leaves an officer's everyday writes out", async () => {
    expect(await recorded('/api/v1/visits')).toBe(0);
    expect(await recorded('/api/v1/farmers/bulk/update')).toBe(0);
  });
});
