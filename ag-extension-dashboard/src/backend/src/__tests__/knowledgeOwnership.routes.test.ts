import express from 'express';
import request from 'supertest';

const mockQuery = jest.fn();
const mockClientQuery = jest.fn();
let mockUser: Record<string, unknown> = { userId: 'admin-1', role: 'admin', isDemo: false };
jest.mock('@/middleware/authorize', () => ({
    authorize: (roles: string[]) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
        req.user = mockUser as never;
        if (!roles.includes(String(mockUser.role))) return res.status(403).json({ success: false });
        return next();
    },
}));
jest.mock('@/services/databaseService', () => ({
    query: (...args: unknown[]) => mockQuery(...args),
    withTransaction: async (fn: (client: { query: typeof mockClientQuery }) => unknown) => fn({ query: mockClientQuery }),
}));
jest.mock('@/services/audit/auditChain', () => ({ appendChainedAuditEntry: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));

import router from '@/routes/knowledge/ownership';
import { appendChainedAuditEntry } from '@/services/audit/auditChain';

const app = express().use(express.json()).use('/knowledge', router);
const ARTICLE = '11111111-1111-4111-8111-111111111111';
const REASON = 'Our own maize manual, written by our agronomists in 2025.';

function articleIs(origin: string | null | undefined) {
    mockClientQuery.mockImplementation(async (sql: string) => {
        if (/SELECT content_origin/.test(sql)) return { rows: origin === undefined ? [] : [{ content_origin: origin }] };
        return { rows: [], rowCount: 1 };
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    mockUser = { userId: 'admin-1', role: 'admin', isDemo: false };
});

describe('whose text an article is', () => {
    it('lists articles in use, newest first, saying which are the organisation’s own, and matches the title literally', async () => {
        mockQuery.mockResolvedValue({ rows: [
            { id: ARTICLE, title: 'Maize manual', source: 'Dynamic Ingestion', source_url: null, content_origin: null, updated_at: '2026-12-01T10:00:00Z' },
            { id: 'a2', title: 'Beans guide', source: null, source_url: null, content_origin: 'organisation', updated_at: '2026-11-01T10:00:00Z' },
        ] });
        const res = await request(app).get('/knowledge/ownership').query({ q: '50%_off' }).expect(200);
        expect(res.body.data.map((row: { title: string; ours: boolean }) => [row.title, row.ours])).toEqual([['Maize manual', false], ['Beans guide', true]]);
        const [sql, params] = mockQuery.mock.calls[0];
        expect(sql).toContain("content_origin IS DISTINCT FROM 'partner_recording'");
        expect(sql).toContain("'pending_review'");
        expect(params).toEqual(['%50\\%\\_off%']);
    });

    it('marks a guide the organisation’s own text, with the reason in the audit log', async () => {
        articleIs(null);
        const res = await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(200);
        expect(res.body.data).toEqual({ id: ARTICLE, ours: true, changed: true });
        const update = mockClientQuery.mock.calls.find(([sql]) => /UPDATE knowledge_articles/.test(sql));
        expect(update?.[1]).toEqual([ARTICLE, 'organisation']);
        const entry = jest.mocked(appendChainedAuditEntry).mock.calls[0][0];
        expect(entry[2]).toBe('knowledge_article.marked_own_text');
        expect(entry[6]).toBe(ARTICLE);
        expect(JSON.parse(String(entry[10]))).toEqual({ from: null, to: 'organisation', _auditContext: { reasonCode: 'own_text', justification: REASON } });
    });

    it('takes it back, also audited', async () => {
        articleIs('organisation');
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: false, reason: REASON }).expect(200);
        expect(mockClientQuery.mock.calls.find(([sql]) => /UPDATE knowledge_articles/.test(sql))?.[1]).toEqual([ARTICLE, null]);
        expect(jest.mocked(appendChainedAuditEntry).mock.calls[0][0][2]).toBe('knowledge_article.own_text_withdrawn');
    });

    it('changes and logs nothing when the article already is what was asked', async () => {
        articleIs('organisation');
        const res = await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(200);
        expect(res.body.data.changed).toBe(false);
        expect(mockClientQuery.mock.calls.some(([sql]) => /UPDATE knowledge_articles/.test(sql))).toBe(false);
        expect(appendChainedAuditEntry).not.toHaveBeenCalled();
    });

    it('refuses a partner’s recording, which keeps its partner’s licence', async () => {
        articleIs('partner_recording');
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(409);
        expect(appendChainedAuditEntry).not.toHaveBeenCalled();
    });

    it('needs a reason, a yes or no, and an article that exists', async () => {
        articleIs(null);
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: 'too short' }).expect(400);
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: 'yes', reason: REASON }).expect(400);
        articleIs(undefined);
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(404);
        await request(app).post('/knowledge/ownership/not-an-id').send({ ours: true, reason: REASON }).expect(404);
        expect(appendChainedAuditEntry).not.toHaveBeenCalled();
    });

    it('is the system administrator’s alone: not a manager, not the demo administrator', async () => {
        mockUser = { userId: 'm1', role: 'regional_manager', isDemo: false };
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(403);
        mockUser = { userId: 'demo-admin', role: 'admin', isDemo: true };
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(403);
        await request(app).get('/knowledge/ownership').expect(403);
        expect(mockClientQuery).not.toHaveBeenCalled();
    });
});
