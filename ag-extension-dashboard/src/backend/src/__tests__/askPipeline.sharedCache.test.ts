import { runAskQuestion } from '@/services/knowledge/askPipeline';
import { query } from '@/services/databaseService';
import { resolveUserContext } from '@/services/knowledge/userContext';
import { cacheSet } from '@/services/cacheService';
import { coordinateSharedGeneration } from '@/services/knowledge/sharedGenerationLease';
import { checkExactCachesOnly } from '@/services/knowledge/cacheLookup';
import { callReasoningAgentic } from '@/services/knowledge/reasoning';
import { logSearch } from '@/services/knowledge/searchLog';
import { persistKnowledgeReview } from '@/services/knowledge/reviewQueue';
import { VectorService } from '@/services/vectorService';
import { findSharedAnswer, knowledgeSourcesRevision, saveSharedAnswer, KNOWLEDGE_BASE_DAYS } from '@/services/knowledge/sharedAnswerCache';
import type { SearchResult } from '@/services/vectorService';
import type { ReasoningResult } from '@/services/aiProvider/aiProvider';
import type { FinalAnswer } from '@/services/knowledge/types';

const ARTICLE = '3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c';
const ARTICLE_REVISION = 'a'.repeat(64);
const ANSWER = 'Scout 20 plants in a W pattern each week and record the share with fresh window-pane damage and live larvae [1]. '
    + 'Hand-pick egg masses where practical and keep field margins free of grassy weeds [1]. Ask your local extension office to confirm the action threshold for your maize growth stage.';

jest.mock('@/services/cacheService', () => ({ cacheSet: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/services/knowledge/sharedGenerationLease', () => ({ coordinateSharedGeneration: jest.fn() }));
jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/services/knowledge/cacheLookup', () => ({ checkExactCachesOnly: jest.fn().mockResolvedValue(null) }));
jest.mock('@/services/knowledge/sharedAnswerCache', () => ({
    ...jest.requireActual('@/services/knowledge/sharedAnswerCache'),
    findSharedAnswer: jest.fn().mockResolvedValue(null),
    saveSharedAnswer: jest.fn().mockResolvedValue(undefined),
    knowledgeSourcesRevision: jest.fn(),
}));
jest.mock('@/services/knowledge/userContext', () => ({
    resolveUserContext: jest.fn(async () => ({ crop: 'maize', country: 'Kenya', region: 'Nakuru', retrievalScope: {tenantId:'a1000000-0000-4000-8000-000000000001',role:'extension_officer',farmerId:null} })),
}));
jest.mock('@/services/knowledge/reasoning', () => ({
    callReasoningAgentic: jest.fn(),
    callReasoningWithTimeout: jest.fn(),
}));
jest.mock('@/services/aiProvider/aiProvider', () => ({
    AIRouter: { routeRequest: jest.fn().mockResolvedValue({ labels: [{ label: 'pest_and_disease', score: 0.9 }] }) },
}));
jest.mock('@/services/vectorService', () => ({ VectorService: { hybridSearch: jest.fn() } }));
jest.mock('@/services/knowledge/webEnrichment', () => ({
    enrichContextWithWebFallbacks: jest.fn(async (_query: string, _categories: string[], _isAgri: boolean, sources: SearchResult[]) => sources),
}));
jest.mock('@/services/knowledge/liveAgriContext', () => ({ fetchLiveAgriContext: jest.fn().mockResolvedValue([]) }));
jest.mock('@/services/knowledge/visuals', () => ({
    postProcessResponse: jest.fn(async (result: ReasoningResult) => ({ visuals: result.visuals, audio: 'spoken-answer' })),
}));
jest.mock('@/services/knowledge/searchLog', () => ({ logSearch: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/services/knowledge/reviewQueue', () => ({
    persistKnowledgeReview: jest.fn().mockResolvedValue({id:'review-1',reviewStatus:'pending'}),
    reviewTriggerFor: jest.requireActual('@/services/knowledge/reviewQueue').reviewTriggerFor,
}));
jest.mock('@/utils/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const QUESTION = 'How do I control fall armyworm in maize?';
const REVISION = { articleIds: [ARTICLE], fingerprint: 'as-retrieved', publicationOrder: '1' };
const mockQuery = jest.mocked(query);
const TENANT = 'a1000000-0000-4000-8000-000000000001';

describe('answers shared between users', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockQuery.mockImplementation(async (sql: string) => (/FROM users/.test(sql)
            ? { rows: [{ tenant_id: TENANT }], rowCount: 1 }
            // The partner library holds no recording of this article.
            : /content_partner_grants/.test(sql) ? { rows: [], rowCount: 0 }
            : { rows: [{ id: ARTICLE, content_origin: 'organisation', article_revision: ARTICLE_REVISION }], rowCount: 1 }) as never);
        jest.mocked(VectorService.hybridSearch).mockResolvedValue([{
            id: ARTICLE,
            content: 'Scout maize weekly for fall armyworm; record fresh damage and live larvae before deciding on control.',
            metadata: { retrieval: { vectorSimilarity: 0.8 }, title: 'Fall armyworm scouting guide', country: 'Kenya', contentOrigin: 'internal', articleRevision: ARTICLE_REVISION },
            score: 0.9,
        }]);
        jest.mocked(callReasoningAgentic).mockResolvedValue({ answer: ANSWER, reasoning: 'From the scouting guide.' });
        jest.mocked(knowledgeSourcesRevision).mockResolvedValue(REVISION);
    });

    it('keeps an answer written from knowledge-base sources for 30 days, under a key without the user', async () => {
        await runAskQuestion('user-1', QUESTION, undefined, { language: 'en' });
        await runAskQuestion('user-2', QUESTION, undefined, { language: 'en' });

        expect(saveSharedAnswer).toHaveBeenCalledTimes(2);
        const [firstKey, response, days, revision] = jest.mocked(saveSharedAnswer).mock.calls[0]!;
        expect(jest.mocked(saveSharedAnswer).mock.calls[1]![0]).toBe(firstKey);
        expect(days).toBe(KNOWLEDGE_BASE_DAYS);
        expect(revision).toBe(REVISION);
        expect(jest.mocked(knowledgeSourcesRevision).mock.calls[0]![0].map(item => item.id)).toEqual([ARTICLE]);
        expect(response.answer).toContain('Scout 20 plants');
        expect(jest.mocked(findSharedAnswer).mock.calls[0]![0]).toBe(firstKey);
    });

    it('answers from the shared cache without searching or calling the AI, and records the question once', async () => {
        const stored: FinalAnswer = {
            answer: ANSWER, reasoning: 'From the scouting guide.', answerMode: 'generated',
            contextUsed: [{ id: ARTICLE, content: 'Guide', metadata: { title: 'Guide', contentOrigin: 'internal', articleRevision: ARTICLE_REVISION }, score: 0.9 }], cached: true,
        };
        jest.mocked(findSharedAnswer).mockResolvedValueOnce(stored);

        const result = await runAskQuestion('user-2', QUESTION, undefined, { language: 'en' });

        expect(result).toMatchObject({ cached: true, reviewStatus: 'not_required' });
        expect(VectorService.hybridSearch).not.toHaveBeenCalled();
        expect(callReasoningAgentic).not.toHaveBeenCalled();
        expect(logSearch).toHaveBeenCalledTimes(1);
    });

    it('discards a cached answer when a partner recording licence has expired', async () => {
        mockQuery.mockImplementation(async (sql: string) => (/FROM users/.test(sql)
            ? { rows: [{ tenant_id: TENANT }], rowCount: 1 }
            : { rows: [{ id: ARTICLE, content_origin: null }], rowCount: 1 }) as never);
        jest.mocked(findSharedAnswer).mockResolvedValueOnce({
            answer: ANSWER,
            reasoning: 'From the partner recording.',
            contextUsed: [{
                id: ARTICLE,
                content: 'Partner transcript.',
                metadata: { title: 'Guide', contentOrigin: 'partner_recording', articleRevision: ARTICLE_REVISION },
                score: 0.9,
            }],
            cached: true,
        } as FinalAnswer);

        const result = await runAskQuestion('user-2', QUESTION, undefined, { language: 'en' });

        expect(result.cached).not.toBe(true);
        expect(VectorService.hybridSearch).toHaveBeenCalled();
        expect(callReasoningAgentic).toHaveBeenCalled();
    });

    describe('a cached answer grounded on a partner recording', () => {
        const partnerAnswer = () => ({
            answer: ANSWER,
            reasoning: 'From the partner recording.',
            contextUsed: [{
                id: ARTICLE,
                content: 'Partner transcript about scouting maize for fall armyworm.',
                metadata: { title: 'Partner guide', country: 'Kenya', contentOrigin: 'partner_recording', articleRevision: ARTICLE_REVISION },
                score: 0.9,
            }],
            cached: true,
        } as FinalAnswer);
        const answeringWith = (grantedTo: string | null) => mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
            if (/FROM users/.test(sql)) return { rows: [{ tenant_id: TENANT }], rowCount: 1 } as never;
            if (/content_partner_grants/.test(sql)) {
                return { rows: [{ id: ARTICLE, granted: params?.[1] === grantedTo }], rowCount: 1 } as never;
            }
            return { rows: [{ id: ARTICLE, content_origin: 'partner_recording', article_revision: ARTICLE_REVISION }], rowCount: 1 } as never;
        });

        it('is reused by someone whose organisation holds the partner\'s grant', async () => {
            answeringWith(TENANT);
            jest.mocked(findSharedAnswer).mockResolvedValueOnce(partnerAnswer());
            const result = await runAskQuestion('user-2', QUESTION, undefined, { language: 'en' });
            expect(VectorService.hybridSearch).not.toHaveBeenCalled();
            expect(result.answer).toContain(ANSWER.slice(0, 20));
        });

        it('is not reused by someone whose organisation has no grant from that partner', async () => {
            answeringWith('another-organisation');
            jest.mocked(findSharedAnswer).mockResolvedValueOnce(partnerAnswer());
            await runAskQuestion('user-2', QUESTION, undefined, { language: 'en' });
            expect(VectorService.hybridSearch).toHaveBeenCalled();
        });
    });

    it('queues a cached high-impact answer and exposes its pending review state', async () => {
        jest.mocked(resolveUserContext).mockResolvedValueOnce({ crop: 'maize', country: 'Kenya', region: 'Nakuru', retrievalScope: { tenantId: TENANT, role: 'farmer', farmerId: 'profile-1' } });
        jest.mocked(checkExactCachesOnly).mockResolvedValueOnce({
            answer: 'Apply a fungicide at 2 ml per litre of water.',
            reasoning: 'Treatment suggestion.',
            contextUsed: [{
                id: ARTICLE,
                content: 'A locally relevant guide.',
                metadata: { title: 'Guide', contentOrigin: 'internal', articleRevision: ARTICLE_REVISION },
                score: 0.9,
            }],
            cached: true,
        } as FinalAnswer);

        const result = await runAskQuestion('user-2', 'How should I treat maize leaf rust?', undefined, { language: 'en' });

        expect(result.reviewStatus).toBe('pending');
        expect(persistKnowledgeReview).toHaveBeenCalledWith(expect.objectContaining({
            userId: 'user-2',
            expectedTenantId: TENANT,
            expectedScope: {tenantId:TENANT,role:'farmer',farmerId:'profile-1'},
            question: 'How should I treat maize leaf rust?',
            trigger: expect.any(String),
            recommendation: 'Apply a fungicide at 2 ml per litre of water.',
            provenance: expect.objectContaining({origin:'cached',candidateHash:expect.stringMatching(/^[0-9a-f]{64}$/),deliveredHash:expect.stringMatching(/^[0-9a-f]{64}$/)}),
        }));
        expect(logSearch).not.toHaveBeenCalled();
        expect(persistKnowledgeReview).toHaveBeenCalledWith(expect.objectContaining({history:expect.objectContaining({answer:result.answer})}));
        expect(result.answer).not.toContain('Apply a fungicide at 2 ml per litre of water.');
        expect(logSearch).not.toHaveBeenCalledWith(expect.anything(),expect.anything(),expect.anything(),expect.anything(),'Apply a fungicide at 2 ml per litre of water.',expect.anything(),expect.anything());
    });

    it('queues a generated high-impact answer and returns its pending review state', async () => {
        jest.mocked(resolveUserContext).mockResolvedValueOnce({ crop: 'maize', country: 'Kenya', region: 'Nakuru', retrievalScope: { tenantId: TENANT, role: 'farmer', farmerId: 'profile-1' } });
        jest.mocked(callReasoningAgentic).mockResolvedValueOnce({
            answer: 'Apply a fungicide at 2 ml per litre of water.',
            reasoning: 'Treatment suggestion.',
        });

        const result = await runAskQuestion('user-1', 'How should I treat maize leaf rust?', undefined, { language: 'en' });

        expect(result.reviewStatus).toBe('pending');
        expect(persistKnowledgeReview).toHaveBeenCalledWith(expect.objectContaining({
            userId: 'user-1',
            expectedTenantId: TENANT,
            expectedScope: {tenantId:TENANT,role:'farmer',farmerId:'profile-1'},
            question: 'How should I treat maize leaf rust?',
            trigger: expect.any(String),
            recommendation: 'Apply a fungicide at 2 ml per litre of water.',
            provenance: expect.objectContaining({origin:'generated',candidateHash:expect.stringMatching(/^[0-9a-f]{64}$/),deliveredHash:expect.stringMatching(/^[0-9a-f]{64}$/)}),
        }));
        expect(result.answer).not.toContain('Apply a fungicide at 2 ml per litre of water.');
        expect(JSON.stringify(result)).not.toContain('candidateHash');
        expect(logSearch).not.toHaveBeenCalled();
        expect(persistKnowledgeReview).toHaveBeenCalledWith(expect.objectContaining({history:expect.objectContaining({answer:result.answer})}));
    });

    it.each(['pending', 'unavailable'] as const)('does not cache review-bound generated answers (%s)', async (status) => {
        jest.mocked(persistKnowledgeReview).mockResolvedValueOnce(status === 'pending' ? {id:'review-id',reviewStatus:'pending'} : null);
        jest.mocked(callReasoningAgentic).mockResolvedValueOnce({
            answer: 'Apply a fungicide at 2 ml per litre of water. '.repeat(8),
            reasoning: 'Treatment suggestion.',
        });
        const result = await runAskQuestion('user-1', 'How should I treat maize leaf rust?', undefined, { language: 'en' });
        expect(result.reviewStatus).toBe(status);
        expect(logSearch).not.toHaveBeenCalled();
        expect(cacheSet).not.toHaveBeenCalled();
        expect(saveSharedAnswer).not.toHaveBeenCalled();
        expect(result.answer).not.toContain('Apply a fungicide at 2 ml per litre');
    });

    it.each(['pending', 'unavailable'] as const)('regenerates instead of reusing a review-bound cache entry (%s)', async (reviewStatus) => {
        const cached: FinalAnswer = { answer: ANSWER, reasoning: '', contextUsed: [], cached: true, reviewStatus };
        jest.mocked(checkExactCachesOnly).mockResolvedValueOnce(cached);
        jest.mocked(findSharedAnswer).mockResolvedValueOnce(cached);
        const result = await runAskQuestion('user-1', QUESTION, undefined, { language: 'en' });
        expect(callReasoningAgentic).toHaveBeenCalledTimes(1);
        expect(result.cached).toBe(false);
    });

    it("prefers the user's own cached answer over a shared one", async () => {
        jest.mocked(checkExactCachesOnly).mockResolvedValueOnce({ answer: ANSWER, reasoning: '', contextUsed: [], cached: true });

        await runAskQuestion('user-1', QUESTION);

        expect(findSharedAnswer).not.toHaveBeenCalled();
    });

    it('skips the shared cache when a new answer is asked for, but keeps the new answer', async () => {
        await runAskQuestion('user-1', QUESTION, undefined, { bypassCache: true, language: 'en' });

        expect(findSharedAnswer).not.toHaveBeenCalled();
        expect(callReasoningAgentic).toHaveBeenCalledTimes(1);
        expect(saveSharedAnswer).toHaveBeenCalledTimes(1);
    });

    it('revalidates and records a coordinated follower answer independently', async () => {
        const previous = process.env.SHARED_GENERATION_COORDINATION_ENABLED;
        process.env.SHARED_GENERATION_COORDINATION_ENABLED = 'true';
        try {
            const stored: FinalAnswer = { answer: ANSWER, reasoning: 'From the guide.', answerMode: 'generated', cached: true,
                contextUsed: [{ id: ARTICLE, content: 'Guide', metadata: { title: 'Guide', contentOrigin: 'internal', articleRevision: ARTICLE_REVISION }, score: 0.9 }] };
            jest.mocked(findSharedAnswer).mockResolvedValueOnce(null).mockResolvedValueOnce(stored);
            jest.mocked(coordinateSharedGeneration).mockImplementationOnce(async (_key, reuse, deliver, generate) => {
                const hit = await reuse();
                return hit ? deliver(hit) : generate(false);
            });
            const result = await runAskQuestion('user-2', QUESTION, undefined, { language: 'en' });
            expect(coordinateSharedGeneration).toHaveBeenCalledTimes(1);
            expect(result.cached).toBe(true);
            expect(callReasoningAgentic).not.toHaveBeenCalled();
            expect(logSearch).toHaveBeenCalledTimes(1);
        } finally {
            if (previous === undefined) delete process.env.SHARED_GENERATION_COORDINATION_ENABLED;
            else process.env.SHARED_GENERATION_COORDINATION_ENABLED = previous;
        }
    });

    it('does not share an answer written from tool output such as a weather forecast', async () => {
        jest.mocked(callReasoningAgentic).mockResolvedValueOnce({ answer: ANSWER, reasoning: '', toolsUsed: ['get_weather_forecast'] });

        const result = await runAskQuestion('user-1', QUESTION, undefined, { language: 'en' });

        expect(saveSharedAnswer).not.toHaveBeenCalled();
        expect(result.toolsUsed).toBeUndefined();
    });

    it('does not share the answer when its sources could not be fingerprinted when retrieved', async () => {
        jest.mocked(knowledgeSourcesRevision).mockResolvedValueOnce(null);

        await runAskQuestion('user-1', QUESTION, undefined, { language: 'en' });

        expect(saveSharedAnswer).not.toHaveBeenCalled();
    });

    it('does not fingerprint sources for questions that are never shared', async () => {
        await runAskQuestion('user-1', QUESTION, [{ type: 'image', data: 'photo' }]);

        expect(knowledgeSourcesRevision).not.toHaveBeenCalled();
        expect(saveSharedAnswer).not.toHaveBeenCalled();
    });

    it('never shares an answer when the asker did not say which language they read', async () => {
        await runAskQuestion('user-1', QUESTION);
        await runAskQuestion('user-1', QUESTION, undefined, { language: '   ' });

        expect(knowledgeSourcesRevision).not.toHaveBeenCalled();
        expect(saveSharedAnswer).not.toHaveBeenCalled();
    });

    it('uses a different shared answer for another country or language', async () => {
        await runAskQuestion('user-1', QUESTION, undefined, { language: 'en' });
        await runAskQuestion('user-1', QUESTION, undefined, { language: 'sw' });
        await runAskQuestion('user-1', QUESTION, undefined, { language: 'en', country: 'Ghana' });

        const keys = jest.mocked(findSharedAnswer).mock.calls.map(call => call[0]);
        expect(new Set(keys).size).toBe(3);
    });
});
