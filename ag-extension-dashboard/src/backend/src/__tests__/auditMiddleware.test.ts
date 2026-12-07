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
