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
let mockSystemAdmin = true;
jest.mock('@/middleware/requireSystemAdmin', () => ({
    requireSystemAdmin: (_req: express.Request, res: express.Response, next: express.NextFunction) =>
        (mockSystemAdmin ? next() : res.status(403).json({ success: false, errorCode: 'SYSTEM_ADMIN_REQUIRED' })),
}));
// Publisher rights: only CABI's are recorded.
jest.mock('@/services/dataSourceRegistryService', () => ({
    assessSourceUseWithRegistry: jest.fn(async (sourceId: string) => ({
        sourceId, use: 'advisory_context', allowed: sourceId === 'cabi-plantwise', policy: null,
        reason: sourceId === 'cabi-plantwise' ? 'Recorded.' : 'Not recorded.', attribution: sourceId === 'cabi-plantwise' ? 'CABI' : null,
    })),
}));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));

import router from '@/routes/knowledge/ownership';
import { appendChainedAuditEntry } from '@/services/audit/auditChain';

const app = express().use(express.json()).use('/knowledge', router);
const ARTICLE = '11111111-1111-4111-8111-111111111111';
const REASON = 'Our own maize manual, written by our agronomists in 2025.';

function articleIs(origin: string | null | undefined, sourceUrl: string | null = '/uploads/manual.txt') {
    mockClientQuery.mockImplementation(async (sql: string) => {
        if (/SELECT content_origin/.test(sql)) return { rows: origin === undefined ? [] : [{ content_origin: origin, source_url: sourceUrl }] };
        return { rows: [], rowCount: 1 };
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    mockUser = { userId: 'admin-1', role: 'admin', isDemo: false };
    mockSystemAdmin = true;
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

    it('says, by the answers’ own check, whether each article is used in answers and whether it still would be without “ours”', async () => {
        mockQuery.mockResolvedValue({ rows: [
            { id: 'up', title: 'Uploaded manual', source: 'Dynamic Ingestion', source_url: '/uploads/m.txt', content_origin: null, updated_at: '2026-12-01T10:00:00Z' },
            { id: 'own', title: 'Uploaded manual, ours', source: 'Dynamic Ingestion', source_url: '/uploads/n.txt', content_origin: 'organisation', updated_at: '2026-12-01T10:00:00Z' },
            { id: 'app', title: 'Written in the app', source: 'internal', source_url: null, content_origin: 'organisation', updated_at: '2026-12-01T10:00:00Z' },
            { id: 'cabi', title: 'CABI factsheet', source: null, source_url: 'https://www.cabi.org/factsheet/1', content_origin: null, updated_at: '2026-12-01T10:00:00Z' },
        ] });
        const res = await request(app).get('/knowledge/ownership').expect(200);
        const by = Object.fromEntries((res.body.data as Array<Record<string, unknown>>).map(row => [row.id, row]));
        expect(by.up).toMatchObject({ ours: false, usedInAnswers: false, basis: 'no_rights', publisher: 'dynamic-ingestion', usedIfNotOurs: false, knownPublisherHost: null });
        expect(by.own).toMatchObject({ ours: true, usedInAnswers: true, basis: 'own_text', usedIfNotOurs: false });
        // Withdrawing "ours" would not stop this one: it was written in the app.
        expect(by.app).toMatchObject({ ours: true, usedInAnswers: true, usedIfNotOurs: true });
        expect(by.cabi).toMatchObject({ ours: false, usedInAnswers: true, basis: 'publisher_rights', publisher: 'cabi-plantwise', knownPublisherHost: 'www.cabi.org' });
    });

    it('asks for an explicit word before marking text from a known publisher’s site as ours', async () => {
        articleIs(null, 'https://www.cabi.org/factsheet/1');
        const refused = await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(409);
        expect(refused.body).toMatchObject({ code: 'KNOWN_PUBLISHER', publisher: 'www.cabi.org' });
        expect(appendChainedAuditEntry).not.toHaveBeenCalled();
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON, notThePublishersText: true }).expect(200);
        expect(appendChainedAuditEntry).toHaveBeenCalledTimes(1);
    });

    it('asks it too for text that names a known publisher only by its source', async () => {
        mockClientQuery.mockImplementation(async (sql: string) => (/SELECT content_origin/.test(sql)
            ? { rows: [{ content_origin: null, source: 'CABI Plantwise factsheet', source_url: null }] }
            : { rows: [], rowCount: 1 }));
        const refused = await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(409);
        expect(refused.body).toMatchObject({ code: 'KNOWN_PUBLISHER', publisher: 'CABI Plantwise factsheet' });
        // An upload names no publisher: no extra word needed.
        articleIs(null, '/uploads/manual.txt');
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(200);
    });

    it('is the system administrator’s alone: not another administrator, a manager, or the demo administrator', async () => {
        mockSystemAdmin = false;
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(403);
        await request(app).get('/knowledge/ownership').expect(403);
        mockSystemAdmin = true;
        mockUser = { userId: 'm1', role: 'regional_manager', isDemo: false };
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(403);
        mockUser = { userId: 'demo-admin', role: 'admin', isDemo: true };
        await request(app).post(`/knowledge/ownership/${ARTICLE}`).send({ ours: true, reason: REASON }).expect(403);
        await request(app).get('/knowledge/ownership').expect(403);
        expect(mockClientQuery).not.toHaveBeenCalled();
    });
});
