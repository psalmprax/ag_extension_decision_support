import { config } from '@/config';
import { AIRouter } from '@/services/aiProvider/aiProvider';
import type { ReasoningResult } from '@/services/aiProvider/aiProvider';
import { VectorService, type SearchResult } from '@/services/vectorService';
import { createHash } from 'crypto';
import { cacheSet } from '@/services/cacheService';
import { logger } from '@/utils/logger';
import { extractAgronomicIntakeContext, normalizeAgronomicQuery, isAgronomicContent } from '@/utils/agronomicQueryNormalizer';
import { checkExactCachesOnly } from '@/services/knowledge/cacheLookup';
import { enrichContextWithWebFallbacks } from '@/services/knowledge/webEnrichment';
import { resolveUserContext, type UserLocation } from '@/services/knowledge/userContext';
import { fetchLiveAgriContext } from '@/services/knowledge/liveAgriContext';
import { callReasoningAgentic } from '@/services/knowledge/reasoning';
import { buildExtractiveAnswer } from '@/services/knowledge/insightExtract';
import { splitQuarantined, quarantineDisclosure } from '@/services/knowledge/groundingPolicy';
import { postProcessResponse } from '@/services/knowledge/visuals';
import { logSearch } from '@/services/knowledge/searchLog';
import { agronomicSafetyGuard } from '@/services/security/agronomicSafetyGuard';
import { buildObservationContext, decidePreDelivery } from '@/services/agroDecisionIntelligence';
import { getAdvisoryMessages } from '@/services/knowledge/advisoryLanguage';
import { persistKnowledgeReview, reviewTriggerFor, type ReviewTrigger, type KnowledgeReviewHistory } from '@/services/knowledge/reviewQueue';
import {
    buildAdvisoryEvidence,
    hasExplicitAdvisoryGeography,
    resolveAdvisoryCountry,
    resolveAdvisoryRegion,
    validateAdvisoryCitations,
} from './advisoryPolicy';
import type { AskOptions, FinalAnswer, KnowledgeAttachment, ReasonOptions } from '@/services/knowledge/types';
import { AdvisoryTimeoutError, withAdvisoryTimeout } from './advisoryRuntime';
import { selectEvidence } from './relevanceGate';
import { coordinateSharedGeneration } from './sharedGenerationLease';
import { getCurrentArticleRevisions, getCurrentContentOrigins, isArticleId } from './contentOrigin';
import {
    ADVISORY_CACHE_VERSION,
    isReviewBoundAnswer,
    findSharedAnswer,
    knowledgeSourcesRevision,
    mayBeShared,
    saveSharedAnswer,
    sharedAnswerDays,
    sharedAnswerKey,
    type SharedAnswerCandidate,
    type SourcesRevision,
} from './sharedAnswerCache';

/**
 * askQuestion pipeline: cache fast-path → parallel retrieval (categorize,
 * vector search, user context) → web + live enrichment → reasoning with
 * extractive fallback. Pure orchestration; domain logic lives in siblings.
 */

async function resolveAggregatedContext(
    queryText: string,
    queryCategories: string[],
    initialContextResults: SearchResult[],
    userContext: UserLocation & { tenantId?: string | null }
): Promise<{ contextResults: SearchResult[]; contextText: string }> {
    const isAgriQuery = queryCategories.length === 0 || isAgronomicContent(queryText) || queryCategories.some(c =>
        ['pest_and_disease', 'agronomy_and_yield', 'climate_and_weather', 'market_prices'].includes(c)
    );

    let contextResults = initialContextResults;
    try {
        contextResults = await withAdvisoryTimeout(
            () => enrichContextWithWebFallbacks(queryText, queryCategories, isAgriQuery, initialContextResults),
            12000, 'Knowledge web enrichment'
        );
    } catch (error) {
        logger.warn('Knowledge web enrichment unavailable; using retrieved evidence:', error);
    }

    if (isAgriQuery) {
        try {
            const liveResults = await withAdvisoryTimeout(
                () => fetchLiveAgriContext(queryCategories, userContext), 12000, 'Knowledge live context'
            );
            contextResults = [...liveResults, ...contextResults];
        } catch (error) {
            logger.warn('Knowledge live context unavailable; no live claims supplied:', error);
        }
    }

    // Quarantine: unverified scrapes never enter grounding text.
    const { groundable, withheld } = splitQuarantined(contextResults);
    contextResults = groundable;

    const evidence = await buildAdvisoryEvidence(contextResults, userContext);
    contextResults = evidence.documents;
    const contextText = evidence.context + quarantineDisclosure(withheld);

    return { contextResults, contextText };
}

async function revalidateCachedSources(
    cachedAnswer: FinalAnswer,
    reasonOptions: ReasonOptions,
): Promise<SearchResult[] | null> {
    const articleIds = [...new Set(cachedAnswer.contextUsed
        .filter(source => isArticleId(String(source.id)))
        .map(source => String(source.id)))];
    let currentOrigins = new Map<string, string | null>();
    let currentRevisions = new Map<string, string>();
    if (articleIds.length) {
        try {
            currentOrigins = await getCurrentContentOrigins(articleIds);
            if (articleIds.some(id => !currentOrigins.has(id))) return null;
            currentRevisions = await getCurrentArticleRevisions(articleIds);
        } catch (error) {
            logger.warn('Could not revalidate cached article origins; discarding cached advisory.', error);
            return null;
        }
    }

    const sources = cachedAnswer.contextUsed.map(source => {
        const id = String(source.id);
        if (!articleIds.includes(id)) return source;
        const metadata = source.metadata as Record<string, unknown>;
        // A missing database row invalidates the whole generated answer, regardless of its cached origin label.
        if (!currentOrigins.has(id) || typeof metadata.articleRevision !== 'string' ||
            !/^[a-f0-9]{64}$/.test(metadata.articleRevision) ||
            currentRevisions.get(id) !== metadata.articleRevision) return null;
        return { ...source, metadata: { ...metadata, contentOrigin: currentOrigins.get(id) ?? undefined } };
    });
    if (sources.some(source => source === null)) return null;
    const evidence = await buildAdvisoryEvidence(
        sources.filter((source): source is SearchResult => source !== null),
        reasonOptions,
    );
    return evidence.documents.length === new Set(cachedAnswer.contextUsed.map(source => String(source.id))).size
        ? sources.filter((source): source is SearchResult => source !== null)
        : null;
}

function preDeliveryAnswer(
    question: string,
    answer: string,
    safetyPassed: boolean,
    quarantineAlert: boolean,
    citationCount: number,
    jurisdictionKnown: boolean,
    language: string | undefined,
) {
    return decidePreDelivery({
        question,
        answer,
        language,
        safetyPassed,
        quarantineAlert,
        citationCount,
        // The current repository does not yet have reviewed claim-to-source links.
        // Never infer claim support from the number of retrieved documents.
        claimEvidence: [],
        jurisdictionKnown,
        observationContext: buildObservationContext(question),
    });
}

function answerAfterPreDelivery(
    answer: string,
    decision: ReturnType<typeof preDeliveryAnswer>,
    language?: string,
): string {
    if (decision.status !== 'withhold_prescription' && decision.status !== 'escalate') return answer;
    const messages = getAdvisoryMessages(language);
    return `${messages.treatment}\n\n${messages.noEvidence}`;
}

async function queueKnowledgeReview(
    userId: string,
    question: string,
    answer: { candidate: string; delivered: string; origin: 'generated' | 'cached' | 'extractive'; history: KnowledgeReviewHistory },
    evidence: ReturnType<typeof validateAdvisoryCitations>['evidence'],
    safetyPassed: boolean,
    deliveryDecision: ReturnType<typeof preDeliveryAnswer>,
    expectedTenantId: string | null,
    requestKeyHash?: string,
    retrievalScope?: ReasonOptions['retrievalScope'],
): Promise<{ status: NonNullable<FinalAnswer['reviewStatus']>; historyHandled: boolean; requestConflict?: boolean }> {
    const trigger: ReviewTrigger | null = reviewTriggerFor(evidence, safetyPassed) ??
        (deliveryDecision.requiresHumanReview ? 'claim_not_adjudicated' : null);
    if (!trigger && !requestKeyHash) return { status: 'not_required', historyHandled: false };
    const persisted = await persistKnowledgeReview({
        userId, expectedTenantId, question, recommendation: answer.candidate, trigger, requestKeyHash, expectedScope: retrievalScope ?? null, history: answer.history,
        provenance: {
            version: 1,
            origin: answer.origin,
            candidateHash: createHash('sha256').update(answer.candidate).digest('hex'),
            deliveredHash: createHash('sha256').update(answer.delivered).digest('hex'),
            decisionHash: deliveryDecision.decisionHash,
            evidenceStatus: evidence.status,
        },
    });
    if (persisted?.reviewStatus === 'conflict') return { status: 'unavailable', historyHandled: true, requestConflict: true };
    return { status: persisted?.reviewStatus ?? 'unavailable', historyHandled: true };
}

const HISTORY_WRITE_TIMEOUT_MS = 2000;

function logSearchWithTimeout(...args: Parameters<typeof logSearch>): void {
    let historyWrite: Promise<void>;
    try {
        historyWrite = Promise.resolve(logSearch(...args));
    } catch (error) {
        logger.error('Knowledge history persistence failed:', error);
        return;
    }

    const handledHistoryWrite = historyWrite.catch(error => {
        logger.error('Knowledge history persistence failed:', error);
    });
    void withAdvisoryTimeout(
        () => handledHistoryWrite,
        HISTORY_WRITE_TIMEOUT_MS,
        'Knowledge history persistence'
    ).catch(error => {
        if (error instanceof AdvisoryTimeoutError) {
            logger.warn('Knowledge history persistence timed out; returning answer without waiting for history:', error);
        } else {
            logger.error('Knowledge history persistence failed:', error);
        }
    });
}

/** Unknown database-source revisions cannot be safely cached. */
function hasArticleRevisions(sources: SearchResult[]): boolean {
    return sources.every(source => !isArticleId(String(source.id)) ||
        (typeof source.metadata.articleRevision === 'string' && /^[a-f0-9]{64}$/.test(source.metadata.articleRevision)));
}

async function cacheAndLogResponse(userId: string, queryText: string, attachments: KnowledgeAttachment[] | undefined, redisKey: string, queryCategories: string[], response: FinalAnswer, historyHandled: boolean): Promise<void> {
    const isAnswerValid = response.answer &&
        typeof response.answer === 'string' &&
        response.answer.length >= 200 &&
        !response.answer.includes('AI assistant is currently unavailable') &&
        !response.answer.includes('No context found in knowledge base');

    if ((!attachments || attachments.length === 0) && !isReviewBoundAnswer(response) && hasArticleRevisions(response.contextUsed)) {
        if (isAnswerValid) {
            const ttl = queryCategories.some(category => ['market_prices', 'climate_and_weather'].includes(category)) ? 60 : 3600;
            cacheSet(redisKey, JSON.stringify(response), ttl).catch(e => logger.error('Failed to set Redis exact cache:', e));
        } else {
            logger.warn(`Skipping caching for low-quality or short answer (${response.answer?.length || 0} chars)`);
        }
    }

    if (!historyHandled) logSearchWithTimeout(
        userId, queryText, queryCategories[0] || 'general_inquiry', undefined,
        response.answer, response.reasoning, response.visuals
    );
}

function handleAskQuestionFallback(queryText: string, contextResults: SearchResult[], error: unknown): FinalAnswer {
    logger.error('RAG analysis failed:', error);

    if (contextResults.length > 0) {
        const fallback = buildExtractiveAnswer(queryText, contextResults);
        return { ...fallback, answerMode: 'extractive' };
    }

    const noResultAnswer: FinalAnswer = {
        answerMode: 'unavailable',
        reasoning: 'No eligible context found in knowledge base and AI provider did not return an answer.',
        answer: `I wasn't able to find information about **"${queryText}"** in the knowledge base, and the AI assistant is currently unavailable. Please try rephrasing your question or check back later.`,
        confidence: 0.1,
        visuals: {
            kpis: [
                { label: 'Source Matches', value: '0', status: 'warning' as const },
                { label: 'Status', value: 'No Results', status: 'warning' as const }
            ],
            charts: [],
            images: [],
            videos: []
        },
        contextUsed: [],
        cached: false
    };

    return noResultAnswer;
}

/** This user's answer cache (Redis, one day) and the answer cache shared between users. */
interface AnswerCacheKeys {
    redisKey: string;
    sharedKey: string;
    /** The knowledge-base sources as retrieved; null when the answer cannot be shared. */
    sourcesRevision: SourcesRevision | null;
}

/** Keep the answer for other people who ask the same thing, when it is safe to share. */
function shareIfSafe(keys: AnswerCacheKeys, candidate: SharedAnswerCandidate): Promise<void> | undefined {
    if (!keys.sourcesRevision || !hasArticleRevisions(candidate.response.contextUsed)) return;
    const days = sharedAnswerDays(candidate);
    if (days !== null) return saveSharedAnswer(keys.sharedKey, candidate.response, days, keys.sourcesRevision);
    return undefined;
}

/** Post-process, attach context, cache-and-log, and return the final answer payload. */
async function finalizeAnswer(
    userId: string,
    queryText: string,
    keys: AnswerCacheKeys,
    queryCategories: string[],
    contextResults: SearchResult[],
    reasoningResult: ReasoningResult,
    attachments: KnowledgeAttachment[] | undefined,
    options?: ReasonOptions,
    awaitSharedPublication = false,
): Promise<FinalAnswer> {
    const evidence = await buildAdvisoryEvidence(contextResults, options);
    if (typeof reasoningResult?.answer !== 'string' || !reasoningResult.answer.trim()) {
        throw new Error('Knowledge advisory provider returned no answer');
    }
    const guarded = agronomicSafetyGuard.guardAndEnrichAdvice(reasoningResult.answer, options?.language);
    const validated = validateAdvisoryCitations(guarded.text, evidence.citations, options?.language);
    const deliveryDecision = preDeliveryAnswer(
        queryText, validated.classificationText, guarded.boundaryCheck.safe,
        guarded.boundaryCheck.quarantineAlert, evidence.citations.length, Boolean(options?.country), options?.language,
    );
    const deliveryAnswer = answerAfterPreDelivery(validated.answer, deliveryDecision, options?.language);
    const deliveryWithheld = deliveryDecision.status === 'withhold_prescription' || deliveryDecision.status === 'escalate';
    const reasoningUnsafe = agronomicSafetyGuard.scanGeneratedAdvice(reasoningResult.reasoning || '').violations.length > 0;
    const visualsUnsafe = agronomicSafetyGuard.scanGeneratedAdvice(JSON.stringify(reasoningResult.visuals || {})).violations.length > 0;
    // Generate any audio from the guarded, pre-delivery-approved answer, never the original prescription.
    const safeReasoning = {
        ...reasoningResult,
        answer: deliveryAnswer,
        reasoning: guarded.boundaryCheck.violations.length > 0 || deliveryWithheld || reasoningUnsafe
            ? 'Treatment details withheld pending current local evidence and independent review.'
            : reasoningResult.reasoning,
        toolCalls: undefined,
        toolsUsed: undefined,
        audio: undefined,
        confidence: undefined,
        visuals: guarded.boundaryCheck.violations.length > 0 || deliveryWithheld || visualsUnsafe ? undefined : reasoningResult.visuals,
    };
    const { visuals, audio } = await postProcessResponse(safeReasoning, queryText, options?.language);

    const response: FinalAnswer = {
        ...safeReasoning,
        answerMode: 'generated',
        visuals,
        audio,
        contextUsed: evidence.documents,
        advisoryQuality: validated.evidence,
        safety: guarded.boundaryCheck,
        deliveryDecision,
        cached: false
    };
    const review = await queueKnowledgeReview(
        userId, queryText, { candidate: reasoningResult.answer, delivered: deliveryAnswer, origin: 'generated',
            history: { answer: response.answer, reasoning: response.reasoning, visuals: response.visuals, category: queryCategories[0] || 'general_inquiry' } }, validated.evidence,
        guarded.boundaryCheck.safe, deliveryDecision, options?.tenantId ?? null, options?.requestKeyHash, options?.retrievalScope,
    );
    response.reviewStatus = review.status;
    if (review.requestConflict) response.requestConflict = true;

    await cacheAndLogResponse(userId, queryText, attachments, keys.redisKey, queryCategories, response, review.historyHandled);
    const publication = shareIfSafe(keys, { response, categories: queryCategories, attachments, toolsUsed: reasoningResult.toolsUsed });
    if (awaitSharedPublication && publication) {
        try { await withAdvisoryTimeout(() => publication, 1500, 'Shared answer publication'); }
        catch { logger.warn('Shared answer publication exceeded its coordination budget'); }
    }
    return response;
}

/**
 * Categorize a query to optimize retrieval.
 * Wrapped in a 10-second timeout so a slow AI provider doesn't block the RAG pipeline.
 */
interface ClassificationLabel {
    score: number;
    label: string;
}

function isClassificationResult(value: unknown): value is { labels: ClassificationLabel[] } {
    if (typeof value !== 'object' || value === null) return false;
    const labels = (value as { labels?: unknown }).labels;
    return Array.isArray(labels);
}

export async function categorizeQuery(queryText: string, options?: ReasonOptions): Promise<string[]> {
    const TIMEOUT_MS = 10000;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
        const classification: unknown = await Promise.race([
            AIRouter.routeRequest('classify', {
                input: queryText,
                options: {
                    taxonomy: 'pest_and_disease, agronomy_and_yield, climate_and_weather, market_prices, general_inquiry',
                    multiLabel: true,
                    preferredProvider: options?.preferredProvider
                }
            }),
            new Promise<never>((_, reject) => {
                timeoutId = setTimeout(
                    () => reject(new Error(`categorizeQuery timed out after ${TIMEOUT_MS}ms`)),
                    TIMEOUT_MS
                );
            }),
        ]).finally(() => clearTimeout(timeoutId));

        if (!isClassificationResult(classification)) return ['general_inquiry'];
        return classification.labels
            .filter((l) => typeof l.score === 'number' && typeof l.label === 'string' && l.score > 0.4)
            .map((l) => l.label);
    } catch (error) {
        const isTimeout = (error as Error).message?.includes('categorizeQuery timed out');
        if (isTimeout) {
            logger.warn('categorizeQuery timeout — falling back to general_inquiry');
        } else {
            logger.error('categorizeQuery failed:', error);
        }
        return ['general_inquiry'];
    }
}

/** A cached answer, unless the asker wants a new one or attached a photo or file. */
async function lookupCachedAnswer(
    lookup: () => Promise<FinalAnswer | null>,
    label: string,
    attachments?: KnowledgeAttachment[],
    options?: AskOptions
): Promise<FinalAnswer | null> {
    if (options?.bypassCache || attachments?.length) return null;
    try {
        const cached = await withAdvisoryTimeout(lookup, 2000, label);
        return cached && !isReviewBoundAnswer(cached) ? cached : null;
    } catch (error) {
        logger.warn(`${label} unavailable; generating a fresh answer:`, error);
        return null;
    }
}

type AdvisoryLocation = Pick<UserLocation, 'country' | 'region' | 'location' | 'lat' | 'lng'>;
type IntakeContext = ReturnType<typeof extractAgronomicIntakeContext>['context'];

function extractIntakeCoordinates(zone?: string): { lat: number; lng: number } | undefined {
    const coordinates = zone?.match(
        /lat(?:itude)?\s*[:=]\s*(-?\d+(?:\.\d+)?)\s*,?\s*lng(?:itude)?\s*[:=]\s*(-?\d+(?:\.\d+)?)/i
    );
    return coordinates ? { lat: Number(coordinates[1]), lng: Number(coordinates[2]) } : undefined;
}

function resolveAdvisoryScope(
    queryText: string,
    options: AskOptions | undefined,
    intakeContext: IntakeContext,
    profile: UserLocation
): { country?: string; region?: string; replaceProfileLocation: boolean } {
    const intakeCountry = intakeContext.locationZone
        ? resolveAdvisoryCountry(intakeContext.locationZone) : undefined;
    const explicitCountry = resolveAdvisoryCountry(queryText) || intakeCountry;
    const explicitRegion = resolveAdvisoryRegion(queryText);
    const hasExplicitGeography = hasExplicitAdvisoryGeography(queryText) || Boolean(intakeContext.locationZone);
    const country = explicitCountry ||
        (hasExplicitGeography ? undefined : resolveAdvisoryCountry('', options?.country || profile.country));
    return {
        country,
        region: explicitRegion || options?.region,
        replaceProfileLocation: Boolean(options?.country || options?.region) ||
            hasExplicitGeography || country !== profile.country,
    };
}

function resolveIntakeLocation(
    queryText: string,
    options: AskOptions | undefined,
    intakeContext: IntakeContext
): AdvisoryLocation {
    const zone = intakeContext.locationZone;
    const coordinates = extractIntakeCoordinates(zone);
    const intakeCountry = zone ? resolveAdvisoryCountry(zone) : undefined;
    const isClimateBand = Boolean(zone && /\bzone\s*\d|^tropical\b/i.test(zone));
    const intakeLocationIsCountry = Boolean(intakeCountry && zone?.trim().toLowerCase() === intakeCountry.toLowerCase());
    const region = resolveAdvisoryRegion(queryText) || options?.region;
    const location = region ? undefined : options?.region ||
        (zone && !isClimateBand && !intakeLocationIsCountry && !coordinates ? zone : undefined);
    return {
        region,
        location,
        lat: coordinates?.lat,
        lng: coordinates?.lng,
    };
}

function resolveLocationContext(
    queryText: string,
    options: AskOptions | undefined,
    intakeContext: IntakeContext,
    profile: UserLocation
): AdvisoryLocation {
    const scope = resolveAdvisoryScope(queryText, options, intakeContext, profile);
    const intakeLocation = resolveIntakeLocation(queryText, options, intakeContext);
    return {
        country: scope.country,
        region: scope.region || (scope.replaceProfileLocation ? undefined : profile.region),
        location: scope.replaceProfileLocation ? intakeLocation.location : profile.location,
        lat: scope.replaceProfileLocation ? intakeLocation.lat : profile.lat,
        lng: scope.replaceProfileLocation ? intakeLocation.lng : profile.lng,
    };
}


async function resolveUserContextSafely(userId: string, queryText: string): Promise<UserLocation> {
    try {
        return await withAdvisoryTimeout(
            () => resolveUserContext(userId, queryText), 5000, 'Knowledge user context'
        );
    } catch (error) {
        logger.warn('Knowledge user context unavailable; proceeding without profile location:', error);
        return { crop: undefined };
    }
}

/** Fused candidates the relevance gate sees, and local passages kept as evidence. */
const GATED_CANDIDATES = 10;
const LOCAL_EVIDENCE = 3;

async function fetchInitialContext(
    queryText: string,
    options?: AskOptions
): Promise<{ queryCategories: string[]; results: SearchResult[] }> {
    const [queryCategories, results] = await Promise.all([
        categorizeQuery(queryText, options),
        // Gate a wider fused list, then keep the best few: with only the top
        // fused 3, a strong vector-only hit could be cut before the relevance
        // gate ever saw it.
        withAdvisoryTimeout(
            () => VectorService.hybridSearch(queryText, GATED_CANDIDATES, {}),
            8000, 'Knowledge vector retrieval'
        ).then(hits => selectEvidence(hits, config.retrieval, LOCAL_EVIDENCE)).catch(error => {
            logger.warn('Knowledge vector retrieval unavailable; continuing without local evidence:', error);
            return [] as SearchResult[];
        }),
    ]);
    return { queryCategories, results };
}

async function buildFallbackResponse(
    userId: string,
    queryText: string,
    queryCategories: string[],
    fallback: FinalAnswer,
    reasonOptions: ReasonOptions
): Promise<FinalAnswer> {
    const guarded = agronomicSafetyGuard.guardAndEnrichAdvice(fallback.answer, reasonOptions.language);
    const fallbackEvidence = await buildAdvisoryEvidence(fallback.contextUsed, reasonOptions);
    const validated = validateAdvisoryCitations(
        guarded.text,
        fallbackEvidence.citations,
        reasonOptions.language
    );
    const deliveryDecision = preDeliveryAnswer(
        queryText, validated.classificationText, guarded.boundaryCheck.safe,
        guarded.boundaryCheck.quarantineAlert, fallbackEvidence.citations.length, Boolean(reasonOptions.country), reasonOptions.language,
    );
    const deliveryAnswer = answerAfterPreDelivery(validated.answer, deliveryDecision, reasonOptions.language);
    const deliveryWithheld = deliveryDecision.status === 'withhold_prescription' || deliveryDecision.status === 'escalate';
    const reasoningUnsafe = agronomicSafetyGuard.scanGeneratedAdvice(fallback.reasoning || '').violations.length > 0;
    const visualsUnsafe = agronomicSafetyGuard.scanGeneratedAdvice(JSON.stringify(fallback.visuals || {})).violations.length > 0;
    const response: FinalAnswer = {
        ...fallback,
        answer: deliveryAnswer,
        confidence: undefined,
        reasoning: guarded.boundaryCheck.violations.length > 0 || deliveryWithheld || reasoningUnsafe
            ? 'Treatment details withheld pending current local evidence and independent review.'
            : fallback.reasoning,
        audio: undefined,
        toolCalls: undefined,
        visuals: guarded.boundaryCheck.violations.length > 0 || deliveryWithheld || visualsUnsafe ? undefined : fallback.visuals,
        advisoryQuality: validated.evidence,
        safety: guarded.boundaryCheck,
        deliveryDecision,
    };
    if (response.answerMode !== 'unavailable') {
        const review = await queueKnowledgeReview(
            userId, queryText, { candidate: fallback.answer, delivered: response.answer, origin: fallback.cached ? 'cached' : 'extractive',
                history: { answer: response.answer, reasoning: response.reasoning, visuals: response.visuals, category: queryCategories[0] } }, validated.evidence,
            guarded.boundaryCheck.safe, deliveryDecision, reasonOptions.tenantId ?? null, reasonOptions.requestKeyHash, reasonOptions.retrievalScope,
        );
        response.reviewStatus = review.status;
        if (review.requestConflict) response.requestConflict = true;
        if (!review.historyHandled) logSearchWithTimeout(userId, queryText, queryCategories[0], undefined, response.answer, response.reasoning, response.visuals);
    } else {
        response.reviewStatus = 'not_required';
    }
    return response;
}

export async function runAskQuestion(
    userId: string,
    queryText: string,
    attachments?: KnowledgeAttachment[],
    options?: AskOptions
): Promise<FinalAnswer> {
    const extractedQuery = extractAgronomicIntakeContext(queryText);
    const cleanQueryText = normalizeAgronomicQuery(extractedQuery.query);
    logger.info('Getting RAG-based knowledge answer', { attachmentCount: attachments?.length || 0, bypassCache: Boolean(options?.bypassCache) });

    const userContext: UserLocation & { tenantId?: string | null } = await resolveUserContextSafely(userId, cleanQueryText);
    const locationContext = resolveLocationContext(cleanQueryText, options, extractedQuery.context, userContext);
    const retrievalScope = userContext.retrievalScope ?? null;
    const tenantId = retrievalScope?.tenantId ?? null;
    Object.assign(userContext, locationContext, { tenantId });
    const reasonOptions: ReasonOptions = { ...options, ...extractedQuery.context, ...locationContext, tenantId, retrievalScope };
    const scope = createHash('sha256').update(JSON.stringify({
        userId, tenantId, retrievalRole: retrievalScope?.role, farmerId: retrievalScope?.farmerId, query: cleanQueryText, country: userContext.country,
        region: reasonOptions.region, location: userContext.location, lat: userContext.lat, lng: userContext.lng,
        crop: userContext.crop, language: options?.language,
        provider: options?.preferredProvider, day: new Date().toISOString().slice(0, 10),
        allowTools: options?.allowTools,
        locationZone: reasonOptions.locationZone, soil: reasonOptions.soil,
        water: reasonOptions.water, goal: reasonOptions.goal,
    })).digest('hex');
    const redisKey = `rag:${ADVISORY_CACHE_VERSION}:${scope}`;
    // Shared reuse is restricted to confirmed non-farmer scope and broad geography.
    // Missing scope/language or farm-specific context must not enter this cache.
    const sharedEligible = Boolean(options?.language?.trim() && retrievalScope &&
        retrievalScope.role !== 'farmer' && !retrievalScope.farmerId &&
        userContext.lat === undefined && userContext.lng === undefined &&
        (!userContext.location || userContext.location === reasonOptions.region));
    const sharedKey = sharedAnswerKey({
        question: cleanQueryText, country: userContext.country, region: reasonOptions.region,
        language: options?.language, locationZone: reasonOptions.locationZone, soil: reasonOptions.soil,
        water: reasonOptions.water, goal: reasonOptions.goal, provider: options?.preferredProvider,
        tenantId, role: retrievalScope?.role, crop: userContext.crop, allowTools: options?.allowTools,
    });

    // This user's context-scoped answer first, then one given to someone else for the same
    // question, place and language from real sources.
    const cachedAnswer =
        await lookupCachedAnswer(() => checkExactCachesOnly(cleanQueryText, redisKey, true), 'Knowledge answer cache', attachments, options) ??
        (sharedEligible ? await lookupCachedAnswer(() => findSharedAnswer(sharedKey), 'Shared answer cache', attachments, options) : null);
    if (cachedAnswer) {
        logger.info('Knowledge answer cache hit (pre-categorization)');
        // A cache entry cannot survive a change in source permissions. If any source
        // is no longer eligible, drop the old generated text and continue through fresh retrieval.
        const currentSources = await revalidateCachedSources(cachedAnswer, reasonOptions);
        if (currentSources) {
            return await buildFallbackResponse(
                userId, cleanQueryText, [], { ...cachedAnswer, contextUsed: currentSources }, reasonOptions,
            );
        }
        logger.warn('Discarding cached advisory because one or more sources no longer pass current rights review.');
    
    }

    // Parallelize categorization and retrieval after resolving location scope.
    const { queryCategories, results: initialContextResults } =
        await fetchInitialContext(cleanQueryText, options);

    const { contextResults, contextText } = await resolveAggregatedContext(
        cleanQueryText,
        queryCategories,
        initialContextResults,
        userContext
    );

    // Fingerprint the sources now, before the answer is written from them (see saveSharedAnswer).
    // An answer whose language was not set is never handed to someone else: it may be in any language.
    const sourcesRevision = sharedEligible && mayBeShared(queryCategories, attachments) ? await knowledgeSourcesRevision(contextResults) : null;

    const generate = async (awaitPublication = false): Promise<FinalAnswer> => {
        try {
            const reasoningResult = await callReasoningAgentic(contextText, cleanQueryText, attachments, reasonOptions, queryCategories);
            return await finalizeAnswer(userId, cleanQueryText, { redisKey, sharedKey, sourcesRevision }, queryCategories, contextResults, reasoningResult, attachments, reasonOptions, awaitPublication);
        } catch (error) {
            const fallback = handleAskQuestionFallback(cleanQueryText, contextResults, error);
            return await buildFallbackResponse(userId, cleanQueryText, queryCategories, fallback, reasonOptions);
        }
    };
    // Opt-in coordination for broadly scoped, knowledge-only requests. Never
    // share raw provider outputs or request-specific review/history operations.
    if (process.env.SHARED_GENERATION_COORDINATION_ENABLED !== 'true' || options?.bypassCache ||
        !sharedEligible || !sourcesRevision || !contextResults.length || !contextResults.every(source => isArticleId(String(source.id)))) {
        return generate();
    }
    return coordinateSharedGeneration(sharedKey, async () => {
        const cached = await lookupCachedAnswer(() => findSharedAnswer(sharedKey), 'Shared generation cache', attachments, options);
        if (!cached) return null;
        const currentSources = await revalidateCachedSources(cached, reasonOptions);
        return currentSources ? { ...cached, contextUsed: currentSources } : null;
    }, cached => buildFallbackResponse(userId, cleanQueryText, queryCategories, cached, reasonOptions), generate);
}
