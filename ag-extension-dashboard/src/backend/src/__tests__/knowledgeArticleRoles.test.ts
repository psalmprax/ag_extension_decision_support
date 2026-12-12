/**
 * Who may change the knowledge base the AI answers every farmer from. Articles belong to no
 * organisation and keep no history, so staff may add one but only an administrator may change
 * an existing article or the order everyone sees. A self-registered account is an officer.
 */
const mockFindUnique = jest.fn();
const mockUpdate = jest.fn();
const mockCreate = jest.fn();
const mockQuery = jest.fn();
jest.mock('@/services/databaseService', () => ({ query: (...args: unknown[]) => mockQuery(...args), getPool: () => ({}) }));
jest.mock('@/services/prismaService', () => ({
  getPrisma: () => ({
    knowledgeArticle: { findUnique: mockFindUnique, update: mockUpdate, create: mockCreate },
    $transaction: async (ops: unknown[]) => ops,
  }),
}));
// Enforces exactly the roles each route declares (the real middleware also checks the token).
jest.mock('@/middleware/authorize', () => ({
  authorize: (roles: string[]) => (req: { user?: { role?: string } }, res: { status: (n: number) => { json: (b: object) => void } }, next: () => void) =>
    (roles.includes(req.user?.role ?? '') ? next() : res.status(403).json({ success: false, error: 'Insufficient permissions' })),
}));
jest.mock('@/services/vectorService', () => ({ VectorService: { upsertDocument: jest.fn().mockResolvedValue(undefined) } }));
jest.mock('@/services/knowledgeService', () => ({ KnowledgeService: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import express from 'express';
import request from 'supertest';
import articlesRouter from '@/routes/knowledge/articles';

const ARTICLE = '7a1d0c3e-2222-4a5b-9c3d-000000000002';

function appAs(role: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: object }).user = { userId: 'u1', role }; next(); });
  app.use('/knowledge', articlesRouter);
  return app;
}

beforeEach(() => {
  mockQuery.mockReset().mockResolvedValue({ rows: [] });
  mockFindUnique.mockReset().mockResolvedValue({ id: ARTICLE, contentType: 'text', title: 'Maize top-dressing' });
  mockUpdate.mockReset().mockImplementation(async ({ data }: { data: object }) => ({ id: ARTICLE, ...data }));
  mockCreate.mockReset().mockImplementation(async ({ data }: { data: object }) => ({ id: ARTICLE, ...data }));
});

describe('changing an existing knowledge article', () => {
  it('is refused to officers (any self-registered account) and managers, and changes nothing', async () => {
    for (const role of ['extension_officer', 'regional_manager', 'farmer']) {
      const res = await request(appAs(role)).put(`/knowledge/${ARTICLE}`).send({ content: 'Apply 400 kg urea per hectare.' });
      expect(res.status).toBe(403);
    }
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('is allowed to an administrator', async () => {
    const res = await request(appAs('admin')).put(`/knowledge/${ARTICLE}`).send({ summary: 'Split the nitrogen dose.' });
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalled();
  });
});

describe('reordering the knowledge base', () => {
  it('is refused to officers and managers', async () => {
    for (const role of ['extension_officer', 'regional_manager']) {
      const res = await request(appAs(role)).post('/knowledge/reorder').send({ items: [{ id: ARTICLE, order: 0 }] });
      expect(res.status).toBe(403);
    }
  });
});

describe('adding an article', () => {
  it('stays open to staff, as the knowledge screen offers it', async () => {
    const res = await request(appAs('extension_officer')).post('/knowledge').send({ title: 'Local note', content: 'Our county plants in March.', category: 'general' });
    expect(res.status).not.toBe(403);
  });
});
