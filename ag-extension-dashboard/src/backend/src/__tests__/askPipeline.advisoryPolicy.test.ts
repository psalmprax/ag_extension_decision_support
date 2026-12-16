import { getAdvisoryMessages } from '@/services/knowledge/advisoryLanguage';
import { runAskQuestion } from '@/services/knowledge/askPipeline';
import { checkExactCachesOnly } from '@/services/knowledge/cacheLookup';
import { findSharedAnswer, knowledgeSourcesRevision, saveSharedAnswer } from '@/services/knowledge/sharedAnswerCache';
import { getCurrentArticleRevisions, getCurrentContentOrigins } from '@/services/knowledge/contentOrigin';
import { resolveUserContext } from '@/services/knowledge/userContext';
import { fetchLiveAgriContext } from '@/services/knowledge/liveAgriContext';
import { callReasoningAgentic } from '@/services/knowledge/reasoning';
import { logSearch } from '@/services/knowledge/searchLog';
import { persistKnowledgeReview } from '@/services/knowledge/reviewQueue';
import { VectorService } from '@/services/vectorService';
import { enrichContextWithWebFallbacks } from '@/services/knowledge/webEnrichment';
import { cacheSet } from '@/services/cacheService';
import { logger } from '@/utils/logger';
import type { SearchResult } from '@/services/vectorService';
import type { ReasoningResult } from '@/services/aiProvider/aiProvider';

const HISTORY_WRITE_TIMEOUT_MS = 2000;

// As deployed before any licence rights are recorded: the built-in source catalogue decides.
jest.mock('@/services/dataSourceRegistryService', () => ({
    assessSourceUseWithRegistry: jest.fn(async (sourceId: string, use: string, scale?: string) =>
        jest.requireActual('@/services/agroDecisionIntelligence').assessSourceUse(sourceId, use, scale)),
}));
jest.mock('@/services/cacheService', () => ({ cacheSet: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/services/knowledge/cacheLookup', () => ({ checkExactCachesOnly: jest.fn().mockResolvedValue(null) }));
jest.mock('@/services/knowledge/sharedAnswerCache', () => ({
    ...jest.requireActual('@/services/knowledge/sharedAnswerCache'),
    findSharedAnswer: jest.fn().mockResolvedValue(null),
    knowledgeSourcesRevision: jest.fn().mockResolvedValue(null),
    saveSharedAnswer: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/services/knowledge/contentOrigin', () => ({
    ...jest.requireActual('@/services/knowledge/contentOrigin'),
    getCurrentContentOrigins: jest.fn().mockResolvedValue(new Map()),
    getCurrentArticleRevisions: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock('@/services/knowledge/userContext', () => ({
    resolveUserContext: jest.fn(async () => ({ crop: 'maize', country: 'Kenya', region: 'Nakuru' })),
}));
jest.mock('@/services/knowledge/reasoning', () => ({
    callReasoningAgentic: jest.fn().mockResolvedValue({
        answer: 'Apply neem oil at 3 ml/L.', reasoning: 'Use 3 ml/L of neem oil.',
        confidence: 0.99, visuals: { kpis: [{ label: 'Dose', value: '3 ml/L', status: 'good' }] },
    }),
    callReasoningWithTimeout: jest.fn(),
}));
jest.mock('@/services/aiProvider/aiProvider', () => ({
    AIRouter: { routeRequest: jest.fn().mockResolvedValue({ labels: [{ label: 'pest_and_disease', score: 0.9 }] }) },
}));
jest.mock('@/services/vectorService', () => ({
    VectorService: { hybridSearch: jest.fn().mockResolvedValue([
        { id: 'source-1', content: 'Scout before selecting a treatment.', metadata: { contentOrigin: 'organisation', retrieval: { vectorSimilarity: 0.8 }, title: 'Extension guidance' }, score: 0.9 },
    ]) },
}));
jest.mock('@/services/knowledge/webEnrichment', () => ({
    enrichContextWithWebFallbacks: jest.fn(async (_query: string, _categories: string[], _isAgri: boolean, sources: SearchResult[]) => sources),
}));
jest.mock('@/services/knowledge/liveAgriContext', () => ({
    fetchLiveAgriContext: jest.fn().mockResolvedValue([]),
}));
jest.mock('@/services/knowledge/visuals', () => ({
    postProcessResponse: jest.fn(async (result: ReasoningResult) => ({ visuals: result.visuals })),
}));
jest.mock('@/services/knowledge/reviewQueue', () => ({
    ...jest.requireActual('@/services/knowledge/reviewQueue'),
    persistKnowledgeReview: jest.fn().mockResolvedValue(null),
}));
jest.mock('@/services/knowledge/searchLog', () => ({
    logSearch: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/utils/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

describe('Knowledge advisory policy integration', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        process.env.KNOWLEDGE_AGENTIC_LOOP = 'true';
    });

    it('guards answer, reasoning and visuals before logging or returning them', async () => {
        const result = await runAskQuestion('user-1', 'How do I treat maize damage?');
        expect(result.answer).toContain('cannot verify');
        expect(result.reasoning).not.toContain('3 ml/L');
        expect(result.confidence).toBeUndefined();
        expect(result.visuals).toBeUndefined();
        expect(result.safety?.safe).toBe(false);
        expect(result.advisoryQuality?.regulatoryAuthorization).toBe('not_established');
        expect(persistKnowledgeReview).toHaveBeenCalledWith(expect.objectContaining({history:expect.objectContaining({answer:result.answer,reasoning:result.reasoning,visuals:undefined})}));
        expect(logSearch).not.toHaveBeenCalled();
        expect(result.reviewStatus).toBe('unavailable');
    });

    it('keeps farmer question content and identity out of pipeline informational logs', async () => {
        const privateQuestion = 'Private-field-marker-721 maize damage';
        const privateUser = 'private-user-marker-721';
        await runAskQuestion(privateUser, privateQuestion);
        const infoLogs = JSON.stringify(jest.mocked(logger.info).mock.calls);
        const warningLogs = JSON.stringify(jest.mocked(logger.warn).mock.calls);
        expect(infoLogs).not.toContain(privateQuestion);
        expect(infoLogs).not.toContain(privateUser);
        expect(warningLogs).not.toContain(privateQuestion);
        expect(logger.info).toHaveBeenCalledWith('Getting RAG-based knowledge answer', {
            attachmentCount: 0, bypassCache: false,
        });
    });

    it('preserves sourced infestation thresholds without treating them as insecticide doses', async () => {
        const answer = 'An example scouting threshold is 20% of plants affected [1]. Confirm the local threshold and maize growth stage before considering an insecticide; follow the registered label.';
        jest.mocked(VectorService.hybridSearch).mockResolvedValueOnce([{
            id: 'threshold-source',
            content: answer,
            metadata: { contentOrigin: 'organisation', retrieval: { vectorSimilarity: 0.8 }, title: 'Example scouting guidance', country: 'Kenya' },
            score: 0.9,
        }]);
        jest.mocked(callReasoningAgentic).mockResolvedValueOnce({
            answer,
            reasoning: 'Distinguish an infestation percentage from a treatment concentration.',
        });

        const result = await runAskQuestion('user-1', 'What are the biological and low-toxicity chemical control thresholds for Fall Armyworm (Spodoptera frugiperda) in maize?');

        expect(result.answer).toContain(answer);
        expect(result.answer).not.toContain('cannot verify a treatment rate');
        expect(result.safety?.safe).toBe(true);
        expect(result.advisoryQuality?.citedSourceNumbers).toEqual([1]);
        expect(result.advisoryQuality?.regulatoryAuthorization).toBe('not_established');
    });

    it('delivers an English answer that only mentions fertiliser prices', async () => {
        const answer = 'Fertiliser prices rose this month; a 50 kg bag of DAP costs about 3,500 shillings in Nakuru [1].';
        jest.mocked(VectorService.hybridSearch).mockResolvedValueOnce([{
            id: 'price-source', content: answer,
            metadata: { contentOrigin: 'organisation', retrieval: { vectorSimilarity: 0.8 }, title: 'Input prices', country: 'Kenya' },
            score: 0.9,
        }]);
        jest.mocked(callReasoningAgentic).mockResolvedValueOnce({ answer, reasoning: 'A price, not an application.' });

        const result = await runAskQuestion('user-1', 'What does fertiliser cost in Nakuru?', undefined, { country: 'Kenya', language: 'en' });

        expect(result.answer).toContain('3,500 shillings');
        expect(result.answer).not.toContain('cannot verify a treatment rate');
    });

    it('never shares exact answer cache keys across users or countries', async () => {
        await runAskQuestion('user-1', 'How do I treat maize damage?');
        await runAskQuestion('user-2', 'How do I treat maize damage?');
        await runAskQuestion('user-1', 'How do I treat maize damage?', undefined, { country: 'India' });
        const keys = jest.mocked(checkExactCachesOnly).mock.calls.map(call => call[1]);
        expect(new Set(keys).size).toBe(3);
        expect(keys.every(key => key.startsWith('rag:advisory-v9:'))).toBe(true);
        expect(jest.mocked(checkExactCachesOnly).mock.calls.every(call => call[2] === true)).toBe(true);
    });

    it('changes the exact answer cache key for effective farm location, coordinates and crop', async () => {
        const profile = { crop: 'maize', country: 'Kenya', region: 'Nakuru', location: 'Farm A', lat: -0.3, lng: 36.1 };
        for (const context of [
            profile,
            { ...profile, location: 'Farm B' },
            { ...profile, lat: -0.4 },
            { ...profile, lng: 36.2 },
            { ...profile, crop: 'beans' },
            profile,
        ]) {
            jest.mocked(resolveUserContext).mockResolvedValueOnce(context);
            await runAskQuestion('user-1', 'What should I plant?');
        }
        const keys = jest.mocked(checkExactCachesOnly).mock.calls.map(call => call[1]);
        expect(keys).toHaveLength(6);
        expect(new Set(keys).size).toBe(5);
        expect(keys[0]).toBe(keys[5]);
    });

    it.each([
        { reason: 'unconfirmed scope', context: { retrievalScope: undefined }, language: 'en' },
        { reason: 'farmer role', context: { retrievalScope: { tenantId: 'tenant-1', role: 'farmer', farmerId: 'farm-1' } }, language: 'en' },
        { reason: 'farmer identity', context: { retrievalScope: { tenantId: 'tenant-1', role: 'extension_officer', farmerId: 'farm-1' } }, language: 'en' },
        { reason: 'latitude', context: { lat: 0 }, language: 'en' },
        { reason: 'longitude', context: { lng: 0 }, language: 'en' },
        { reason: 'local farm location', context: { location: 'Farm A' }, language: 'en' },
        { reason: 'missing language', context: {}, language: undefined },
    ])('excludes $reason from shared-cache lookup and write admission', async ({ context, language }) => {
        jest.mocked(resolveUserContext).mockResolvedValueOnce({
            crop: 'maize', country: 'Kenya', region: 'Nakuru',
            retrievalScope: { tenantId: 'tenant-1', role: 'extension_officer', farmerId: null },
            ...context,
        });
        await runAskQuestion('user-1', 'Maize advice', undefined, { language });
        expect(findSharedAnswer).not.toHaveBeenCalled();
        expect(knowledgeSourcesRevision).not.toHaveBeenCalled();
        expect(saveSharedAnswer).not.toHaveBeenCalled();
    });

    it('admits a confirmed officer with broad geography and explicit language to shared-cache lookup and fingerprinting', async () => {
        jest.mocked(resolveUserContext).mockResolvedValueOnce({
            crop: 'maize', country: 'Kenya', region: 'Nakuru', location: 'Nakuru',
            retrievalScope: { tenantId: 'tenant-1', role: 'extension_officer', farmerId: null },
        });
        await runAskQuestion('user-1', 'Maize advice', undefined, { language: 'en' });
        expect(findSharedAnswer).toHaveBeenCalledTimes(1);
        expect(knowledgeSourcesRevision).toHaveBeenCalledTimes(1);
    });

    it.each([
        '3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c',
        '00000000-0000-0000-0000-000000000001',
    ])('rejects cached generated text when database article %s no longer exists, even without an origin label', async id => {
        jest.mocked(checkExactCachesOnly).mockResolvedValueOnce({
            answer: 'Deleted article content [1].', reasoning: '', cached: true, answerMode: 'generated',
            contextUsed: [{ id, content: 'Deleted article content', metadata: { title: 'Deleted source' }, score: 0.9 }],
        });
        jest.mocked(getCurrentContentOrigins).mockResolvedValueOnce(new Map());
        const result = await runAskQuestion('user-1', 'Maize advice');
        expect(getCurrentContentOrigins).toHaveBeenCalledWith([id]);
        expect(callReasoningAgentic).toHaveBeenCalledTimes(1);
        expect(result.cached).toBe(false);
        expect(result.answer).not.toContain('Deleted article content');
    });

    it.each(['changed', 'missing', 'unchanged'] as const)('handles %s database article revision on exact cache reuse', async state => {
        const id = '3f1c2b4a-8d6e-4f7a-9b0c-1d2e3f4a5b6c';
        const revision = 'a'.repeat(64);
        jest.mocked(checkExactCachesOnly).mockResolvedValueOnce({
            answer: 'Scout maize fields regularly [1].', reasoning: '', cached: true, answerMode: 'generated',
            contextUsed: [{ id, content: 'Scout maize fields regularly.', metadata: { title: 'Guide', contentOrigin: 'organisation', ...(state === 'missing' ? {} : { articleRevision: revision }) }, score: 0.9 }],
        });
        jest.mocked(getCurrentContentOrigins).mockResolvedValueOnce(new Map([[id, 'organisation']]));
        jest.mocked(getCurrentArticleRevisions).mockResolvedValueOnce(new Map([[id, state === 'changed' ? 'b'.repeat(64) : revision]]));
        const result = await runAskQuestion('user-1', 'Maize advice');
        expect(result.cached).toBe(state === 'unchanged');
        expect(callReasoningAgentic).toHaveBeenCalledTimes(state === 'unchanged' ? 0 : 1);
    });

    it('passes explicit country and language to the reasoning policy', async () => {
        await runAskQuestion('user-1', 'Maize advice in India', undefined, {
            language: 'hi', preferredProvider: 'aihubmix', allowTools: false,
        });
        expect(resolveUserContext).toHaveBeenCalledWith('user-1', expect.any(String));
        expect(callReasoningAgentic).toHaveBeenCalledWith(
            expect.any(String), expect.any(String), undefined,
            expect.objectContaining({ country: 'India', language: 'hi', allowTools: false }),
            expect.any(Array)
        );
    });

    it('uses explicit broad-region questions instead of the saved country or injected climate zone', async () => {
        const query = 'What season is West Africa going through now for crops to be planted? [Agronomic Context: Location/Zone=Zone 5–6 (Temperate / Midwest), Soil=Well-Drained Loam / Silt, Water=Rainfed / Dryland, Goal=Commercial Yield]';
        jest.mocked(resolveUserContext).mockResolvedValueOnce({
            crop: 'maize', country: 'Canada', location: 'Ontario', region: 'Ontario', lat: 43.65, lng: -79.38,
        });
        jest.mocked(callReasoningAgentic).mockResolvedValueOnce({
            answer: 'West Africa spans different rainfall zones; planting is timed to local rainy-season onset. Confirm the country and current rainfall outlook before sowing.',
            reasoning: 'Answer at the region scale without treating the Midwest profile as the location.',
        });

        const result = await runAskQuestion('user-1', query);

        expect(result.answer).toContain('West Africa spans different rainfall zones');
        expect(VectorService.hybridSearch).toHaveBeenLastCalledWith(
            'What season is West Africa going through now for crops to be planted?', 10, {}
        );
        expect(callReasoningAgentic).toHaveBeenLastCalledWith(
            expect.any(String),
            'What season is West Africa going through now for crops to be planted?',
            undefined,
            expect.objectContaining({
                country: undefined,
                region: 'West Africa',
                locationZone: 'Zone 5–6 (Temperate / Midwest)',
                soil: 'Well-Drained Loam / Silt',
            }),
            expect.any(Array)
        );
        expect(fetchLiveAgriContext).toHaveBeenLastCalledWith(
            expect.any(Array),
            expect.objectContaining({
                country: undefined, location: undefined, region: 'West Africa', lat: undefined, lng: undefined,
            })
        );
    });

    it('continues with explicit location when profile lookup fails', async () => {
        jest.mocked(resolveUserContext).mockRejectedValueOnce(new Error('Database unavailable'));

        await runAskQuestion('user-1', 'Maize advice', undefined, { country: 'India', language: 'hi' });

        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('without profile location'), expect.any(Error)
        );
        expect(callReasoningAgentic).toHaveBeenCalledWith(
            expect.any(String), expect.any(String), undefined,
            expect.objectContaining({ country: 'India', language: 'hi' }), expect.any(Array)
        );
    });

    it('bounds a stalled profile lookup and proceeds without inventing a location', async () => {
        jest.useFakeTimers();
        try {
            jest.mocked(resolveUserContext).mockReturnValueOnce(new Promise(() => {}));
            const pending = runAskQuestion('user-1', 'Maize advice');
            await jest.advanceTimersByTimeAsync(5000);
            await pending;

            expect(logger.warn).toHaveBeenCalledWith(
                expect.stringContaining('without profile location'), expect.any(Error)
            );
            expect(callReasoningAgentic).toHaveBeenCalledWith(
                expect.any(String), expect.any(String), undefined,
                expect.objectContaining({ country: undefined, region: undefined }), expect.any(Array)
            );
        } finally {
            jest.useRealTimers();
        }
    });

    it('returns explicitly labelled source excerpts when synthesis fails', async () => {
        jest.mocked(callReasoningAgentic).mockRejectedValueOnce(new Error('Provider unavailable'));
        const result = await runAskQuestion('user-1', 'Maize advice');

        expect(result.answerMode).toBe('extractive');
        expect(result.contextUsed.map(source => source.id)).toEqual(['source-1']);
        expect(cacheSet).not.toHaveBeenCalled();
        expect(logSearch).toHaveBeenCalledTimes(1);
    });

    it('falls back to source excerpts when the provider returns only whitespace', async () => {
        jest.mocked(callReasoningAgentic).mockResolvedValueOnce({ answer: '   ', reasoning: '' });
        const result = await runAskQuestion('user-1', 'Maize advice');

        expect(result.answerMode).toBe('extractive');
        expect(result.answer.trim()).not.toBe('');
        expect(logger.error).toHaveBeenCalledWith('RAG analysis failed:', expect.any(Error));
    });

    it('reports unavailability when retrieval, enrichment and synthesis all fail', async () => {
        jest.mocked(VectorService.hybridSearch).mockRejectedValueOnce(new Error('Retrieval unavailable'));
        jest.mocked(enrichContextWithWebFallbacks).mockRejectedValueOnce(new Error('Web unavailable'));
        jest.mocked(callReasoningAgentic).mockRejectedValueOnce(new Error('Provider unavailable'));
        const result = await runAskQuestion('user-1', 'Maize advice');

        expect(result.answerMode).toBe('unavailable');
        expect(result.contextUsed).toEqual([]);
        expect(result.advisoryQuality?.sourceCount).toBe(0);
        expect(cacheSet).not.toHaveBeenCalled();
        expect(logSearch).not.toHaveBeenCalled();
    });

    it('does not use quarantined or foreign-country sources for fallback', async () => {
        jest.mocked(VectorService.hybridSearch).mockResolvedValueOnce([
            {
                id: 'quarantined', content: 'Unreviewed source content.',
                metadata: { contentOrigin: 'organisation', retrieval: { vectorSimilarity: 0.8 }, quarantine: true }, score: 0.99,
            },
            {
                id: 'foreign', content: 'Foreign-country source content.',
                metadata: { contentOrigin: 'organisation', retrieval: { vectorSimilarity: 0.8 }, country: 'India' }, score: 0.99,
            },
        ]);
        jest.mocked(callReasoningAgentic).mockRejectedValueOnce(new Error('Provider unavailable'));
        const result = await runAskQuestion('user-1', 'Maize advice in Kenya');

        expect(result.answerMode).toBe('unavailable');
        expect(result.contextUsed).toEqual([]);
        expect(result.answer).not.toContain('source content');
        expect(logSearch).not.toHaveBeenCalled();
    });

    it('passes a review-required cached answer to atomic history persistence only once', async () => {
        jest.mocked(checkExactCachesOnly).mockResolvedValueOnce({
            answer: 'Cached guidance.', reasoning: '', contextUsed: [], cached: true, answerMode: 'generated',
        });

        const result = await runAskQuestion('user-1', 'Maize advice');

        expect(result.cached).toBe(true);
        expect(callReasoningAgentic).not.toHaveBeenCalled();
        expect(logSearch).not.toHaveBeenCalled();
        expect(persistKnowledgeReview).toHaveBeenCalledTimes(1);
        expect(persistKnowledgeReview).toHaveBeenCalledWith(expect.objectContaining({history:expect.objectContaining({answer:`Cached guidance.\n\n${getAdvisoryMessages('en').noEvidence}`})}));
    });

    it.each(['generated', 'cached', 'extractive'] as const)(
        'returns the %s answer when ordinary history persistence stalls',
        async path => {
            jest.useFakeTimers();
            try {
                const safeSource: SearchResult = {id:'source-1',content:'Scout before selecting a treatment.',metadata:{contentOrigin:'organisation',retrieval:{vectorSimilarity:0.8},title:'Extension guidance'},score:0.9};
                if (path === 'cached') {
                    jest.mocked(checkExactCachesOnly).mockResolvedValueOnce({
                        answer: 'Scout the maize field regularly [1].', reasoning: '', contextUsed: [safeSource], cached: true, answerMode: 'generated',
                    });
                } else if (path === 'extractive') {
                    jest.mocked(VectorService.hybridSearch).mockResolvedValueOnce([{...safeSource,content:'Scout the maize field regularly and record leaf damage [1].'}]);
                    jest.mocked(callReasoningAgentic).mockRejectedValueOnce(new Error('Provider unavailable'));
                } else {
                    jest.mocked(resolveUserContext).mockReturnValueOnce(new Promise(() => {}));
                    jest.mocked(callReasoningAgentic).mockResolvedValueOnce({answer:'Scout maize fields regularly [1].',reasoning:'Field observation.'});
                }
                let rejectWrite: (error: Error) => void = () => { throw new Error('Write not started'); };
                jest.mocked(logSearch).mockReturnValueOnce(new Promise((_resolve, reject) => {
                    rejectWrite = reject;
                }));

                let settled = false;
                const pending = runAskQuestion('user-1', 'Maize advice').then(result => {
                    settled = true;
                    return result;
                });
                await jest.advanceTimersByTimeAsync(path === 'generated' ? 5000 : 0);
                expect(settled).toBe(true);
                expect(logSearch).toHaveBeenCalledTimes(1);
                const result = await pending;
                await jest.advanceTimersByTimeAsync(HISTORY_WRITE_TIMEOUT_MS - 1);
                expect(logger.warn).not.toHaveBeenCalledWith(
                    expect.stringContaining('history persistence timed out'), expect.any(Error)
                );
                await jest.advanceTimersByTimeAsync(1);

                expect(result.answerMode).toBe(path === 'extractive' ? 'extractive' : 'generated');
                expect(result.cached).toBe(path === 'cached');
                expect(logger.warn).toHaveBeenCalledWith(
                    expect.stringContaining('history persistence timed out'), expect.any(Error)
                );
                rejectWrite(new Error('Late database failure'));
                await Promise.resolve();
                expect(logger.error).toHaveBeenCalledWith(
                    'Knowledge history persistence failed:', expect.any(Error)
                );
            } finally {
                jest.useRealTimers();
            }
        }
    );

    it('returns the answer and reports a history persistence failure', async () => {
        jest.mocked(logSearch).mockRejectedValueOnce(new Error('Database failure'));
        jest.mocked(callReasoningAgentic).mockResolvedValueOnce({answer:'Scout maize fields regularly [1].',reasoning:'Field observation.'});

        const result = await runAskQuestion('user-1', 'Maize advice');

        expect(result.answerMode).toBe('generated');
        expect(logger.error).toHaveBeenCalledWith('Knowledge history persistence failed:', expect.any(Error));
    });
});
