/**
 * A partner's recordings are read only by organisations the partner granted its library to: in
 * knowledge search (plain, cached and advanced), a single article, the offline pack and the
 * commercial API. Everyone else gets the rest of the results, as if the recording were not there.
 */
jest.mock('@/services/databaseService', () => ({ query: jest.fn(), getPool: jest.fn(() => ({})) }));
jest.mock('@/services/dataGovernanceService', () => ({ getPrincipalTenantId: jest.fn() }));
jest.mock('@/services/cacheService', () => ({ cacheGet: jest.fn(), cacheSet: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/services/knowledgeService', () => ({
    KnowledgeService: { logSearch: jest.fn().mockResolvedValue(undefined), searchKnowledge: jest.fn() },
    getKnowledgeEvidenceStatus: jest.fn(),
}));
jest.mock('@/services/ragV2Service', () => ({ RAGV2Service: { enhancedSearch: jest.fn() } }));
jest.mock('@/services/apiClientService', () => ({
    authenticateCommercialAccess: (_req: unknown, _res: unknown, next: () => void) => next(),
    apiClientService: { checkAndRecordUsage: jest.fn() },
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import express from 'express';
import request from 'supertest';
import { query } from '@/services/databaseService';
import { getPrincipalTenantId } from '@/services/dataGovernanceService';
import { cacheGet } from '@/services/cacheService';
import { RAGV2Service } from '@/services/ragV2Service';
import searchRouter from '@/routes/knowledge/search';
import articlesRouter from '@/routes/knowledge/articles';
import metaRouter from '@/routes/knowledge/meta';
import commercialRouter from '@/routes/commercialKnowledge';

const RECORDING = '7b0c6a52-1f3e-4d1a-9c2b-5e8f0a1d2c3b';
const OWN = '2d9e1f40-6a7b-4c8d-9e0f-1a2b3c4d5e6f';
const article = (id: string, title: string) => ({ id, title, content: `${title} text`, category: 'pests', source: 'x', crops: [], tags: [], regions: [] });
const ARTICLES = [article(RECORDING, 'Kilimo Radio on armyworm'), article(OWN, 'Our scouting guide')];

function app() {
    const server = express();
    server.use((req, _res, next) => {
        const userId = req.header('x-user');
        if (userId) Object.assign(req, { user: { userId, role: req.header('x-role') ?? 'farmer', isDemo: req.header('x-demo') === 'true' } });
        next();
    });
    server.use('/knowledge', searchRouter, metaRouter, articlesRouter);
    server.use('/commercial/knowledge', commercialRouter);
    return server;
}

const GRANTED = 'user-in-granted-organisation';
const OTHER = 'user-in-another-organisation';

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(cacheGet).mockResolvedValue(null);
    jest.mocked(getPrincipalTenantId).mockImplementation(async userId =>
        userId === GRANTED ? 'a1000000-0000-4000-8000-000000000001' : 'a2000000-0000-4000-8000-000000000002');
    jest.mocked(query).mockImplementation((async (sql: string, params?: unknown[]) => {
        if (/content_partner_grants/.test(sql)) {
            // The library holds RECORDING; only the first organisation holds the partner's grant.
            const ids = params?.[0] as string[];
            const hidden = ids.includes(RECORDING) && params?.[1] !== 'a1000000-0000-4000-8000-000000000001';
            return { rows: hidden ? [{ id: RECORDING }] : [], rowCount: 0 };
        }
        if (/COUNT\(\*\)/.test(sql)) return { rows: [{ count: '2' }], rowCount: 1 };
        if (/WHERE id = \$1|WHERE id::text = \$1/.test(sql)) return { rows: ARTICLES.filter(a => a.id === params?.[0]), rowCount: 1 };
        return { rows: ARTICLES, rowCount: 2 };
    }) as never);
});

const titles = (body: { data: { articles: Array<{ title?: string; metadata?: { title?: string } }> } }) =>
    body.data.articles.map(a => a.title ?? a.metadata?.title);

describe('knowledge search', () => {
    it('shows the recording to the granted organisation, and only the rest to another', async () => {
        const granted = await request(app()).get('/knowledge/search').set('x-user', GRANTED);
        expect(titles(granted.body)).toEqual(['Kilimo Radio on armyworm', 'Our scouting guide']);
        expect(granted.body.data.total).toBe(2);

        const other = await request(app()).get('/knowledge/search').set('x-user', OTHER);
        expect(titles(other.body)).toEqual(['Our scouting guide']);
        expect(other.body.data.total).toBe(1);
    });

    it('filters a cached page for each reader, though the cache is shared', async () => {
        const page = { success: true, data: { articles: ARTICLES, total: 2, limit: 10, offset: 0 } };
        jest.mocked(cacheGet).mockResolvedValue(JSON.stringify(page));
        const other = await request(app()).get('/knowledge/search').set('x-user', OTHER);
        expect(titles(other.body)).toEqual(['Our scouting guide']);
        expect(other.body.data.total).toBe(1);
    });

    it('filters advanced search results and their citations', async () => {
        jest.mocked(RAGV2Service.enhancedSearch).mockResolvedValue({
            results: ARTICLES.map(a => ({ articleId: a.id, content: a.content, metadata: { title: a.title }, score: 0.9 })),
            graphContext: '',
            citations: ARTICLES.map(a => ({ sourceId: a.id, title: a.title, category: 'pests', excerpt: a.content, score: 0.9 })),
        } as never);
        const other = await request(app()).get('/knowledge/search?query=armyworm&v2=true').set('x-user', OTHER);
        expect(titles(other.body)).toEqual(['Our scouting guide']);
        expect(other.body.data.citations.map((c: { sourceId: string }) => c.sourceId)).toEqual([OWN]);
    });
});

describe('a system administrator', () => {
    it('reads every partner\'s recordings, to correct them, whatever their own organisation holds', async () => {
        const admin = await request(app()).get('/knowledge/search').set('x-user', OTHER).set('x-role', 'admin');
        expect(titles(admin.body)).toEqual(['Kilimo Radio on armyworm', 'Our scouting guide']);
        expect((await request(app()).get(`/knowledge/${RECORDING}`).set('x-user', OTHER).set('x-role', 'admin')).status).toBe(200);
    });

    it('but not the demo administrator, whose password is public', async () => {
        const demo = await request(app()).get('/knowledge/search').set('x-user', OTHER).set('x-role', 'admin').set('x-demo', 'true');
        expect(titles(demo.body)).toEqual(['Our scouting guide']);
        expect((await request(app()).get(`/knowledge/${RECORDING}`).set('x-user', OTHER).set('x-role', 'admin').set('x-demo', 'true')).status).toBe(404);
    });
});

describe('one article', () => {
    it('opens for the granted organisation and is not found for another', async () => {
        expect((await request(app()).get(`/knowledge/${RECORDING}`).set('x-user', GRANTED)).status).toBe(200);
        expect((await request(app()).get(`/knowledge/${RECORDING}`).set('x-user', OTHER)).status).toBe(404);
        expect((await request(app()).get(`/knowledge/${OWN}`).set('x-user', OTHER)).status).toBe(200);
    });
});

describe('the offline pack', () => {
    it('leaves the recording out for another organisation', async () => {
        const other = await request(app()).get('/knowledge/offline-pack').set('x-user', OTHER);
        expect(other.body.data.articles.map((a: { title: string }) => a.title)).toEqual(['Our scouting guide']);
    });
});

describe('the commercial knowledge API', () => {
    it('never serves a partner recording: partners grant them to organisations, not API clients', async () => {
        const search = await request(app()).get('/commercial/knowledge/search');
        expect(search.body.data.articles.map((a: { title: string }) => a.title)).toEqual(['Our scouting guide']);
        expect((await request(app()).get(`/commercial/knowledge/article/${RECORDING}`)).status).toBe(404);
        expect((await request(app()).get(`/commercial/knowledge/article/${OWN}`)).status).toBe(200);
    });
});
