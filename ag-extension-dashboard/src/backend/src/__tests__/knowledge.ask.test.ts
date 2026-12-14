import express from 'express';
import request from 'supertest';
import router from '@/routes/knowledge/search';
import { getKnowledgeEvidenceStatus, KnowledgeService } from '@/services/knowledgeService';
import { usageService } from '@/services/usageService';

jest.mock('@/services/knowledgeService', () => ({
    KnowledgeService: { askQuestion: jest.fn() },
    getKnowledgeEvidenceStatus: jest.fn(() => 'context_only'),
}));
jest.mock('@/services/usageService', () => ({
    usageService: {
        // AI answers are a paid service: most tests here are for an account that has it.
        isFreeUser: jest.fn().mockResolvedValue(false),
        checkDailyKnowledgeLimit: jest.fn().mockResolvedValue({ allowed: true, remaining: 3, limit: 3 }),
        recordKnowledgeSearch: jest.fn().mockResolvedValue(undefined),
    },
}));
jest.mock('@/services/cacheService', () => ({ cacheGet: jest.fn(), cacheSet: jest.fn() }));
jest.mock('@/services/serviceAccessService', () => ({ hasServiceAccess: jest.fn().mockResolvedValue(false) }));
jest.mock('@/services/databaseService', () => ({ getPool: jest.fn(), query: jest.fn() }));
jest.mock('@/services/tavilyService', () => ({ tavilyService: {} }));
jest.mock('@/utils/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const app = express();
app.use(express.json(), (req, _res, next) => {
    Object.assign(req, { user: { userId: 'farmer-1', role: 'farmer' } });
    next();
});
app.use('/knowledge', router);

describe('Knowledge answer availability', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('refuses a Free account without the Knowledge AI grant, before asking or charging anything', async () => {
        jest.mocked(usageService.isFreeUser).mockResolvedValueOnce(true);

        const res = await request(app).post('/knowledge/ask').send({ question: 'Maize advice' });

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({ success: false, upgradeRequired: true });
        expect(KnowledgeService.askQuestion).not.toHaveBeenCalled();
        expect(usageService.recordKnowledgeSearch).not.toHaveBeenCalled();
    });

    it('returns 503 without charging quota when no answer is available', async () => {
        jest.mocked(KnowledgeService.askQuestion).mockResolvedValueOnce({
            answer: 'The assistant is unavailable.', reasoning: '', contextUsed: [], cached: false,
            answerMode: 'unavailable',
        });

        const res = await request(app).post('/knowledge/ask').send({ question: 'Maize advice' });

        expect(res.status).toBe(503);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toContain('unavailable');
        expect(res.body.data).toBeUndefined();
        expect(usageService.recordKnowledgeSearch).not.toHaveBeenCalled();
    });

    it('does not return a successful review-bound answer or a share token when persistence is unconfirmed', async () => {
        jest.mocked(KnowledgeService.askQuestion).mockResolvedValueOnce({answer:'Safe guidance.',reasoning:'',contextUsed:[],cached:false,answerMode:'generated',reviewStatus:'unavailable'});
        const res = await request(app).post('/knowledge/ask').send({question:'Maize advice'});
        expect(res.status).toBe(503);
        expect(res.body.data).toBeUndefined();
        expect(usageService.recordKnowledgeSearch).not.toHaveBeenCalled();
    });

    it('rejects duplicate durable keys without returning an answer or share token', async () => {
        jest.mocked(KnowledgeService.askQuestion).mockResolvedValueOnce({answer:'not replayed',reasoning:'',contextUsed:[],cached:false,answerMode:'generated',reviewStatus:'unavailable',requestConflict:true});
        const res=await request(app).post('/knowledge/ask').set('Idempotency-Key','test-key').send({question:'Maize advice'});
        expect(res.status).toBe(409);
        expect(res.body).toMatchObject({errorCode:'KNOWLEDGE_REQUEST_ALREADY_COMMITTED'});
        expect(res.body.data).toBeUndefined();
        expect(KnowledgeService.askQuestion).toHaveBeenCalledWith('farmer-1','Maize advice',undefined,expect.objectContaining({requestKeyHash:expect.stringMatching(/^[a-f0-9]{64}$/)}));
    });

    it('rejects conflicting key headers before synthesis', async () => {
        const res=await request(app).post('/knowledge/ask').set('Idempotency-Key','first').set('X-Idempotency-Key','second').send({question:'Maize advice'});
        expect(res.status).toBe(400);
        expect(KnowledgeService.askQuestion).not.toHaveBeenCalled();
    });

    it.each(['generated', 'extractive'] as const)('preserves %s answer mode and quota accounting', async answerMode => {
        jest.mocked(KnowledgeService.askQuestion).mockResolvedValueOnce({
            answer: 'Scout maize fields.', reasoning: '', contextUsed: [], cached: false, answerMode,
        });

        const res = await request(app).post('/knowledge/ask').send({ question: 'Maize advice' });

        expect(res.status).toBe(200);
        expect(res.body.data.answerMode).toBe(answerMode);
        expect(res.body.data.dailyRemaining).toBe(2);
        expect(usageService.recordKnowledgeSearch).not.toHaveBeenCalled();
    });

    it('signs the answer for the person who asked, so they can share it into a chat', async () => {
        jest.mocked(KnowledgeService.askQuestion).mockResolvedValueOnce({
            answer: 'Scout maize fields weekly.', reasoning: '', cached: false, answerMode: 'generated',
            contextUsed: [{ id: 'doc-1', content: 'Scouting guide', score: 0.9, metadata: { title: 'Scouting maize', sourceUrl: 'https://example.org/scout' } }],
        } as unknown as Awaited<ReturnType<typeof KnowledgeService.askQuestion>>);

        const res = await request(app).post('/knowledge/ask').send({ question: 'Maize advice' });

        const { readSharedAnswer } = await import('@/services/chat/shareToken');
        expect(readSharedAnswer(res.body.data.shareToken, 'farmer-1')).toMatchObject({
            from: 'knowledge', question: 'Maize advice', answer: 'Scout maize fields weekly.',
            sources: [{ n: 1, title: 'Scouting maize', url: 'https://example.org/scout' }],
        });
    });

    it('marks a shared answer as general guidance when its references are invalid', async () => {
        jest.mocked(getKnowledgeEvidenceStatus).mockReturnValueOnce('verified_sources');
        jest.mocked(KnowledgeService.askQuestion).mockResolvedValueOnce({
            answer: 'Scout maize fields weekly.', reasoning: '', cached: false, answerMode: 'generated',
            contextUsed: [{ id: 'doc-1', content: 'Scouting guide', score: 0.9, metadata: { title: 'Scouting maize', sourceUrl: 'https://example.org/scout' } }],
            advisoryQuality: { invalidReferences: true },
        } as unknown as Awaited<ReturnType<typeof KnowledgeService.askQuestion>>);

        const res = await request(app).post('/knowledge/ask').send({ question: 'Maize advice' });

        const { readSharedAnswer } = await import('@/services/chat/shareToken');
        expect(readSharedAnswer(res.body.data.shareToken, 'farmer-1')?.basis).toBe('general');
    });
});
