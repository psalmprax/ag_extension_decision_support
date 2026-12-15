import { createHash } from 'crypto';
import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import type { FinalAnswer, KnowledgeAttachment } from '@/services/knowledge/types';
import type { SearchResult } from '@/services/vectorService';

/**
 * Answers shared between users: when one person's question was answered from real sources,
 * the next person who asks the same question, for the same place and in the same language,
 * gets that answer without another AI call.
 *
 * Only answers that are safe to hand to someone else are kept:
 *   - they cite at least one retrieved source, and every citation points at a real source;
 *   - the safety guard changed nothing and raised no quarantine alert;
 *   - no live data (weather, prices, satellite, soil grids) and no tool output went into them,
 *     and the question is not about prices or weather;
 *   - no photo or file was attached.
 * Answers from knowledge-base articles are kept 30 days; answers that also drew on web search
 * results (searched over the past week) are kept 7. The month is part of the key, so a seasonal
 * answer is never reused in a later month. The knowledge-base articles behind the answer are
 * fingerprinted when they are retrieved; the answer is saved only if they are unchanged when it
 * is written, and before reuse they are compared again: an article since edited, re-tagged for
 * review or deleted means the answer is dropped and a new one is made.
 *
 * The key is a hash: the tenant, role and question are not stored in plaintext in the key.
 */

/** Bump to drop every cached answer (per-user and shared) when the answer policy changes. */
export const ADVISORY_CACHE_VERSION = 'advisory-v9';

/** Never cache advice whose original candidate is needed for human review. */
export function isReviewBoundAnswer(response: FinalAnswer): boolean {
    return response.reviewStatus === 'pending' || response.reviewStatus === 'unavailable' ||
        response.deliveryDecision?.requiresHumanReview === true ||
        response.deliveryDecision?.status === 'withhold_prescription' || response.deliveryDecision?.status === 'escalate';
}

export const KNOWLEDGE_BASE_DAYS = 30;
export const WEB_SOURCE_DAYS = 7;

const REAL_TIME_CATEGORIES = new Set(['market_prices', 'climate_and_weather']);
const KNOWLEDGE_ARTICLE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WEB_RESULT_ID = /^web-/;
const MIN_ANSWER_LENGTH = 200;
const MAX_CACHE_OPERATIONS = 8;
const MAX_CLEANUP_BATCH = 200;
const CLEANUP_INTERVAL_MS = 60_000;
let activeOperations = 0;
let cleanupDueAt = 0;
let cleanupRunning = false;

// Hold admission until the database promise actually settles, even if an
// outer advisory deadline has already returned a fallback to its caller.
async function withCacheAdmission<T>(fallback: T, work: () => Promise<T>): Promise<T> {
    if (activeOperations >= MAX_CACHE_OPERATIONS) return fallback;
    activeOperations++;
    try { return await work(); }
    finally { activeOperations--; }
}

// One bounded, opportunistic cleanup batch per process per minute at most.
// Do not queue behind a locked cache row or sweep the entire table on each save.
async function cleanupExpiredIfDue(): Promise<void> {
    if (cleanupRunning || Date.now() < cleanupDueAt) return;
    cleanupRunning = true;
    cleanupDueAt = Date.now() + CLEANUP_INTERVAL_MS;
    try {
        await query(
            `WITH expired AS MATERIALIZED (
                 SELECT scope_key FROM shared_answer_cache WHERE expires_at <= NOW()
                 ORDER BY expires_at, scope_key LIMIT $1 FOR UPDATE SKIP LOCKED
             )
             DELETE FROM shared_answer_cache AS cache USING expired WHERE cache.scope_key = expired.scope_key`,
            [MAX_CLEANUP_BATCH],
        );
    } catch (error) {
        logger.warn('Shared answer cache cleanup failed:', error);
    } finally { cleanupRunning = false; }
}

export interface SharedAnswerScope {
    question: string;
    country?: string;
    region?: string;
    language?: string;
    locationZone?: string;
    soil?: string;
    water?: string;
    goal?: string;
    provider?: string;
    tenantId?: string | null;
    role?: string;
    crop?: string;
    allowTools?: boolean;
}

/** The same question typed with different capitals, spacing or end punctuation. */
export function normalizeSharedQuestion(question: string): string {
    return question
        .normalize('NFKC')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, '')
        .replace(/[\s?？!！.。…]+$/u, '')
        .trim();
}

function scopeValue(value?: string): string {
    return (value || '').trim().toLowerCase();
}

export function sharedAnswerKey(scope: SharedAnswerScope, now: Date = new Date()): string {
    return createHash('sha256').update(JSON.stringify({
        version: ADVISORY_CACHE_VERSION,
        question: normalizeSharedQuestion(scope.question),
        country: scopeValue(scope.country),
        region: scopeValue(scope.region),
        language: scopeValue(scope.language),
        locationZone: scopeValue(scope.locationZone),
        soil: scopeValue(scope.soil),
        water: scopeValue(scope.water),
        goal: scopeValue(scope.goal),
        provider: scopeValue(scope.provider),
        tenantId: scope.tenantId ?? null,
        role: scopeValue(scope.role),
        crop: scopeValue(scope.crop),
        allowTools: scope.allowTools ?? null,
        month: now.toISOString().slice(0, 7),
    })).digest('hex');
}

export interface SharedAnswerCandidate {
    response: FinalAnswer;
    categories: string[];
    attachments?: KnowledgeAttachment[];
    /** Names of tools whose output the answer drew on. */
    toolsUsed?: string[];
}

/** Whether an answer to this question could be shared at all, before it is written. */
export function mayBeShared(categories: string[], attachments?: KnowledgeAttachment[]): boolean {
    return !attachments?.length && !categories.some(category => REAL_TIME_CATEGORIES.has(category));
}

/** How many days this answer may be shared, or null when it must not be. */
export function sharedAnswerDays({ response, categories, attachments, toolsUsed }: SharedAnswerCandidate): number | null {
    if (isReviewBoundAnswer(response) || toolsUsed?.length || !mayBeShared(categories, attachments)) return null;
    if (response.answerMode !== 'generated') return null;
    if (typeof response.answer !== 'string' || response.answer.length < MIN_ANSWER_LENGTH) return null;

    const quality = response.advisoryQuality;
    if (!quality || quality.sourceCount === 0 || quality.citedSourceNumbers.length === 0 || quality.invalidReferences) return null;

    const safety = response.safety;
    if (!safety || !safety.safe || safety.violations.length > 0 || safety.quarantineAlert || safety.hazardLevel !== 'safe') return null;

    const ids = response.contextUsed.map(source => String(source.id));
    if (ids.length === 0) return null;
    // Live data (ids "live-…") and anything not from the knowledge base or web search is never shared.
    if (!ids.every(id => KNOWLEDGE_ARTICLE_ID.test(id) || WEB_RESULT_ID.test(id))) return null;
    return ids.some(id => WEB_RESULT_ID.test(id)) ? WEB_SOURCE_DAYS : KNOWLEDGE_BASE_DAYS;
}

function knowledgeArticleIds(sources: SearchResult[]): string[] {
    return [...new Set(sources.map(source => String(source.id)).filter(id => KNOWLEDGE_ARTICLE_ID.test(id)))];
}

/** The knowledge-base articles an answer is written from, as they were when retrieved. */
export interface SourcesRevision {
    articleIds: string[];
    fingerprint: string;
}

export async function knowledgeSourcesRevision(sources: SearchResult[]): Promise<SourcesRevision | null> {
    const articleIds = knowledgeArticleIds(sources);
    return withCacheAdmission<SourcesRevision | null>(null, async () => {
        try {
            const result = await query<{ fingerprint: string }>(
                `SELECT knowledge_sources_fingerprint($1::uuid[]) AS fingerprint
                 WHERE NOT EXISTS (SELECT 1 FROM unnest($1::uuid[]) AS expected(id)
                     WHERE NOT EXISTS (SELECT 1 FROM knowledge_articles a WHERE a.id = expected.id))`,
                [articleIds],
            );
            const fingerprint = result.rows[0]?.fingerprint;
            return fingerprint ? { articleIds, fingerprint } : null;
        } catch (error) {
            logger.warn('Could not fingerprint the answer sources; the answer will not be shared:', error);
            return null;
        }
    });
}

/** What is stored: the answer without its spoken audio and without the per-request cache flag. */
function storedAnswer(response: FinalAnswer): Partial<FinalAnswer> {
    const stored: Partial<FinalAnswer> = { ...response };
    delete stored.cached;
    delete stored.audio;
    return stored;
}

function isStoredAnswer(value: unknown): value is Omit<FinalAnswer, 'cached'> {
    if (typeof value !== 'object' || value === null) return false;
    const answer = value as { answer?: unknown; contextUsed?: unknown };
    return typeof answer.answer === 'string' && answer.answer.length >= MIN_ANSWER_LENGTH && Array.isArray(answer.contextUsed);
}

/**
 * Saves the answer only while its sources still match `revision`, taken when they were
 * retrieved: an article edited while the answer was being written would otherwise be stored
 * with the new article's fingerprint and an answer written from the old one.
 */
export async function saveSharedAnswer(key: string, response: FinalAnswer, days: number, revision: SourcesRevision): Promise<void> {
    if (isReviewBoundAnswer(response)) return;
    const sourceIds = knowledgeArticleIds(response.contextUsed);
    // A revision for a subset (or a different set) cannot certify this answer.
    const expected = [...new Set(revision.articleIds.map(id => id.toLowerCase()))].sort();
    const actual = [...new Set(sourceIds.map(id => id.toLowerCase()))].sort();
    if (JSON.stringify(expected) !== JSON.stringify(actual)) return;
    return withCacheAdmission<void>(undefined, async () => {
        try {
            const saved = await query(
                `INSERT INTO shared_answer_cache (scope_key, answer, source_ids, sources_fingerprint, expires_at)
                 SELECT $1, $2::jsonb, $3::uuid[], knowledge_sources_fingerprint($3::uuid[]), NOW() + make_interval(days => $4::int)
                 WHERE knowledge_sources_fingerprint($5::uuid[]) = $6
                   AND NOT EXISTS (SELECT 1 FROM unnest($3::uuid[]) AS expected(id)
                       WHERE NOT EXISTS (SELECT 1 FROM knowledge_articles a WHERE a.id = expected.id))
                 ON CONFLICT (scope_key) DO UPDATE SET
                     answer = EXCLUDED.answer,
                     source_ids = EXCLUDED.source_ids,
                     sources_fingerprint = EXCLUDED.sources_fingerprint,
                     hit_count = 0,
                     created_at = NOW(),
                     last_hit_at = NULL,
                     expires_at = EXCLUDED.expires_at`,
                [key, JSON.stringify(storedAnswer(response)), sourceIds, days, revision.articleIds, revision.fingerprint],
            );
            if ((saved.rowCount ?? 0) === 0) {
                logger.info('Not saving the answer for reuse: a source article changed while it was being written.');
            }
            await cleanupExpiredIfDue();
        } catch (error) {
            logger.warn('Could not save the answer for reuse:', error);
        }
    });
}

interface SharedAnswerRow {
    answer: unknown;
}

export async function findSharedAnswer(key: string): Promise<FinalAnswer | null> {
    return withCacheAdmission<FinalAnswer | null>(null, async () => {
        try {
            // Select, validate and count the very row returned by PostgreSQL. Avoid a
            // second network round trip and never delete a replacement by key alone.
            // SKIP LOCKED avoids queueing cache readers behind a writer; a busy row
            // is a miss rather than a reason to block advisory delivery.
            const result = await query<SharedAnswerRow>(
                `WITH candidate AS MATERIALIZED (
                     SELECT scope_key FROM shared_answer_cache
                     WHERE scope_key = $1 AND expires_at > NOW()
                       AND source_ids IS NOT NULL
                       AND sources_fingerprint = knowledge_sources_fingerprint(source_ids)
                       AND NOT EXISTS (SELECT 1 FROM unnest(source_ids) AS expected(id)
                           WHERE NOT EXISTS (SELECT 1 FROM knowledge_articles a WHERE a.id = expected.id))
                       AND jsonb_typeof(answer->'answer') = 'string'
                       AND char_length(answer->>'answer') >= $2
                       AND jsonb_typeof(answer->'contextUsed') = 'array'
                       AND NOT (answer @> '{"reviewStatus":"pending"}'::jsonb
                             OR answer @> '{"reviewStatus":"unavailable"}'::jsonb
                             OR answer @> '{"deliveryDecision":{"requiresHumanReview":true}}'::jsonb
                             OR answer @> '{"deliveryDecision":{"status":"withhold_prescription"}}'::jsonb
                             OR answer @> '{"deliveryDecision":{"status":"escalate"}}'::jsonb)
                     FOR UPDATE SKIP LOCKED
                 )
                 UPDATE shared_answer_cache AS cache
                 SET hit_count = LEAST(cache.hit_count::bigint + 1, 2147483647)::int, last_hit_at = NOW()
                 FROM candidate WHERE cache.scope_key = candidate.scope_key
                 RETURNING cache.answer`,
                [key, MIN_ANSWER_LENGTH],
            );
            const row = result.rows[0];
            // Keep the application-level shape/review checks as defense in depth.
            if (!row || !isStoredAnswer(row.answer) || isReviewBoundAnswer({ ...row.answer, cached: true })) return null;
            return { ...row.answer, cached: true };
        } catch (error) {
            logger.warn('Shared answer lookup failed; making a new answer:', error);
            return null;
        }
    });
}
