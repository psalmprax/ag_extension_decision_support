/** A partner's published recording keeps its transcript and credit unless an administrator corrects it. */
const mockQuery = jest.fn();
const mockFindUnique = jest.fn();
const mockUpdate = jest.fn();
const mockCreate = jest.fn();
const mockUpsert = jest.fn();
jest.mock('@/services/databaseService', () => ({ query: (...args: unknown[]) => mockQuery(...args), getPool: () => ({}) }));
jest.mock('@/services/prismaService', () => ({
  getPrisma: () => ({ knowledgeArticle: { findUnique: mockFindUnique, update: mockUpdate, create: mockCreate } }),
}));
jest.mock('@/middleware/authorize', () => ({
  authorize: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('@/services/vectorService', () => ({ VectorService: { upsertDocument: (...args: unknown[]) => mockUpsert(...args) } }));
jest.mock('@/services/knowledgeService', () => ({ KnowledgeService: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import express from 'express';
import request from 'supertest';
import articlesRouter from '@/routes/knowledge/articles';

const ARTICLE = '7a1d0c3e-1111-4a5b-9c3d-000000000001';

function appAs(role: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: object }).user = { userId: 'u1', role }; next(); });
  app.use('/knowledge', articlesRouter);
  return app;
}

beforeEach(() => {
  mockQuery.mockReset().mockResolvedValue({ rows: [{ exists: 1 }] });
  mockFindUnique.mockReset().mockResolvedValue({ id: ARTICLE, contentType: 'text', title: 'Fall armyworm scouting' });
  mockUpdate.mockReset().mockImplementation(async ({ data }: { data: object }) => ({ id: ARTICLE, ...data }));
  mockCreate.mockReset().mockImplementation(async ({ data }: { data: object }) => ({ id: ARTICLE, ...data }));
  mockUpsert.mockReset().mockResolvedValue(undefined);
});

/** The statements that record an article's origin (knowledge_articles.content_origin). */
const originWrites = () => mockQuery.mock.calls.filter(call => String(call[0]).includes('content_origin'));

describe('who holds the rights to an article written in the knowledge editor', () => {
  it('records a new article as the organisation\'s own, before indexing it, even when it cites a publisher', async () => {
    mockUpsert.mockRejectedValue(new Error('no embedding provider'));
    await request(appAs('extension_officer')).post('/knowledge')
      .send({ title: 'Armyworm scouting', content: 'Scout weekly.', source: 'Adapted from CABI', sourceUrl: 'https://www.cabi.org/x' });
    expect(originWrites().map(call => call[1])).toEqual([[ARTICLE, 'organisation']]);
    expect(mockUpsert).toHaveBeenCalled();
  });

  it('keeps an article\'s origin when it is edited: editing a crawled page does not make it the organisation\'s', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const res = await request(appAs('admin')).put(`/knowledge/${ARTICLE}`).send({ summary: 'Corrected summary.' });
    expect(res.status).toBe(200);
    expect(originWrites()).toEqual([]);
  });
});

describe('PUT /knowledge/:id on a partner recording', () => {
  it('is refused to an officer and a manager, and changes nothing', async () => {
    for (const role of ['extension_officer', 'regional_manager']) {
      const res = await request(appAs(role)).put(`/knowledge/${ARTICLE}`).send({ source: 'Someone else' });
      expect(res.status).toBe(403);
    }
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('is allowed to an administrator', async () => {
    const res = await request(appAs('admin')).put(`/knowledge/${ARTICLE}`).send({ summary: 'Scout the funnel at dawn.' });
    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('article source links', () => {
  it('refuses a source link that is not a web address', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const res = await request(appAs('admin')).put(`/knowledge/${ARTICLE}`).send({ sourceUrl: 'javascript:alert(document.cookie)' });
    expect(res.status).toBe(400);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
