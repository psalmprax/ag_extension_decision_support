import { randomUUID } from 'node:crypto';
import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { reviewFarmerAccessSql } from './reviewAccess';

/**
 * Why an AI recommendation was queued for human agronomic review.
 *   - safety_boundary:    the safety guard rewrote or flagged the advice
 *   - invalid_references: the answer cited sources it was not given
 *   - no_sources:         nothing was retrieved, so the answer is the model's own
 *   - farmer_request:     the farmer asked for a human to check it
 *   - officer_edit:       the officer corrected the AI's draft reply before sending it
 *   - claim_not_adjudicated: a high-impact claim had no independent, claim-specific evidence review
 */
export type ReviewTrigger = 'safety_boundary' | 'invalid_references' | 'no_sources' | 'farmer_request' | 'officer_edit' | 'claim_not_adjudicated';

export const REVIEW_TRIGGERS: readonly ReviewTrigger[] = ['safety_boundary', 'invalid_references', 'no_sources', 'farmer_request', 'officer_edit', 'claim_not_adjudicated'];

// Bound review-only contention on each application pool. Hold the slot
// until the database operation actually settles, even if a caller times out.
const MAX_CONCURRENT_REVIEW_WRITES = 2;
const REVIEW_STATEMENT_TIMEOUT_MS = 1_500;
let activeReviewWrites = 0;
async function withReviewWriteSlot<T>(write: () => Promise<T>): Promise<T | null> {
    if (activeReviewWrites >= MAX_CONCURRENT_REVIEW_WRITES) {
        logger.warn('Review write capacity exhausted; review not confirmed');
        return null;
    }
    activeReviewWrites += 1;
    try {
        return await write();
    } finally {
        activeReviewWrites -= 1;
    }
}

export interface AdvisoryEvidenceSummary {
    status: string;
    invalidReferences: boolean;
}

/**
 * Which AI answers a human agronomist should check, most serious reason first.
 * Answers grounded in retrieved sources with valid citations are not queued:
 * the queue is for advice nobody has evidence for, so it stays reviewable.
 */
export function reviewTriggerFor(evidence: AdvisoryEvidenceSummary, safetySafe: boolean): ReviewTrigger | null {
    if (!safetySafe) return 'safety_boundary';
    if (evidence.invalidReferences) return 'invalid_references';
    if (evidence.status === 'general_guidance_only') return 'no_sources';
    return null;
}

/**
 * Queue an AI answer given in a farmer's conversation for review. Only
 * conversations linked to a farmer are queued (the review is about advice to
 * that farmer). Never throws: the farmer's answer must not depend on the queue.
 * Returns the review id, or null when nothing was queued.
 */
export async function enqueueAdvisoryReview(params: {
    conversationId: string;
    createdBy: string;
    recommendation: string;
    trigger: ReviewTrigger;
}): Promise<string | null> {
    try {
        const result = await withReviewWriteSlot(() => query<{ id: string }>(
            `INSERT INTO recommendation_reviews
               (tenant_id, farmer_id, created_by, recommendation, evidence_status, trigger)
             SELECT f.tenant_id, cv.farmer_id, $2, $3, 'no_verified_source', $4
             FROM chat_conversations cv
             JOIN farmers f ON f.id = cv.farmer_id
             WHERE cv.id = $1 AND cv.kind = 'farmer_thread' AND f.is_active IS TRUE
             FOR SHARE OF f
             RETURNING id`,
            [params.conversationId, params.createdBy, params.recommendation, params.trigger],
            { statementTimeoutMs: REVIEW_STATEMENT_TIMEOUT_MS },
        ));
        const id = result?.rows[0]?.id ?? null;
        if (id) logger.info(`Queued AI recommendation ${id} for agronomic review (${params.trigger})`);
        return id;
    } catch (error) {
        logger.warn('Could not queue AI recommendation for review:', error);
        return null;
    }
}

export interface KnowledgeReviewHistory {
    answer: string;
    reasoning?: string;
    visuals?: unknown;
    category?: string;
}

interface KnowledgeReviewInput {
    userId: string;
    expectedTenantId: string | null;
    question: string;
    recommendation: string;
    trigger: ReviewTrigger | null;
    requestKeyHash?: string;
    history: KnowledgeReviewHistory;
    provenance?: { version: 1; origin: 'generated' | 'cached' | 'extractive'; candidateHash: string; deliveredHash: string; decisionHash: string; evidenceStatus: string };
}

interface PersistedKnowledgeReview {
    id: string | null;
    reviewStatus: 'pending' | 'not_required' | 'conflict';
}

interface KnowledgeCommitRow {
    id: string | null;
    review_required: boolean;
    request_conflict?: boolean;
}

// The same generated UUID identifies both rows. An uncertain commit is never
// retried blindly, and confirmation requires both records plus current scope.
async function confirmKnowledgeReview(id: string, userId: string, expectedTenantId: string | null): Promise<KnowledgeCommitRow | null> {
    try {
        const result = await query<KnowledgeCommitRow>(
            `SELECT r.id, TRUE AS review_required FROM recommendation_reviews r
              JOIN knowledge_searches h ON h.id=r.id AND h.user_id=r.created_by
              JOIN users u ON u.id = r.created_by
              JOIN farmers f ON f.id = r.farmer_id
              WHERE r.id = $1 AND r.created_by = $2 AND u.role = 'farmer'
                AND r.tenant_id = $3 AND r.tenant_id IS NOT DISTINCT FROM f.tenant_id
                AND r.recommendation <> '[deleted]'
                AND ${reviewFarmerAccessSql('f','u',true)}
              FOR SHARE OF r,u,f,h`,
            [id, userId, expectedTenantId], { statementTimeoutMs: 500 },
        );
        return result.rows[0] ?? null;
    } catch {
        logger.warn('Knowledge review commit could not be confirmed');
        return null;
    }
}

async function writeKnowledgeReview(params: KnowledgeReviewInput, reviewId: string): Promise<KnowledgeCommitRow | null> {
    try {
        const result = await query<KnowledgeCommitRow>(
            `WITH eligible_user AS MATERIALIZED (
                 SELECT u.* FROM users u WHERE u.id=$1 AND u.is_active IS TRUE AND u.is_demo IS NOT TRUE
                   AND u.tenant_id IS NOT DISTINCT FROM $6
                 FOR SHARE OF u
             ), eligible_farmer AS MATERIALIZED (
                 SELECT f.id,f.tenant_id,u.id AS created_by FROM eligible_user u
                 JOIN LATERAL (
                    SELECT profile.id,profile.tenant_id FROM farmers profile
                     WHERE profile.user_id=u.id AND ${reviewFarmerAccessSql('profile','u',true)}
                     ORDER BY profile.created_at DESC,profile.id LIMIT 1 FOR SHARE OF profile
                 ) f ON true
                 WHERE u.role = 'farmer' AND f.tenant_id = $6
             ), eligible_writer AS MATERIALIZED (
                 SELECT created_by FROM eligible_farmer
                 UNION ALL SELECT id FROM eligible_user WHERE role IN ('admin','regional_manager','extension_officer','agent')
             ), reservation AS (
                 INSERT INTO knowledge_request_identities(created_by,request_key_hash)
                 SELECT created_by,$12::varchar FROM eligible_writer WHERE $12::varchar IS NOT NULL
                 ON CONFLICT(created_by,request_key_hash) DO NOTHING RETURNING created_by
             ), admitted AS MATERIALIZED (
                 SELECT created_by FROM eligible_writer
                 WHERE $12::varchar IS NULL OR EXISTS (SELECT 1 FROM reservation)
             ), review AS (
                 INSERT INTO recommendation_reviews
                    (tenant_id,farmer_id,created_by,recommendation,evidence_status,trigger,review_provenance,id)
                 SELECT tenant_id,id,created_by,$2::text,'no_verified_source',$3::varchar,$4::jsonb,$5::uuid FROM eligible_farmer
                 WHERE $3::varchar IS NOT NULL AND EXISTS (SELECT 1 FROM admitted)
                 RETURNING id,created_by
             ), history AS (
                 INSERT INTO knowledge_searches (id,user_id,query,answer,reasoning,visuals,category,created_at)
                 SELECT $5::uuid,a.created_by,$7::text,$8::text,$9::text,$10::jsonb,$11::text,NOW()
                 FROM admitted a
                 LEFT JOIN review r ON r.created_by=a.created_by
                 WHERE r.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM eligible_farmer WHERE $3::varchar IS NOT NULL)
                 RETURNING id
             )
             SELECT h.id,EXISTS(SELECT 1 FROM review r WHERE r.id=h.id) AS review_required,FALSE AS request_conflict FROM history h
             UNION ALL
             SELECT NULL::uuid,FALSE,TRUE FROM eligible_writer
             WHERE $12::varchar IS NOT NULL AND NOT EXISTS (SELECT 1 FROM reservation)`,
            [
                params.userId,
                `Question:\n${params.question}\n\nAnswer:\n${params.recommendation}`,
                params.trigger,
                params.provenance ? JSON.stringify(params.provenance) : null,
                reviewId,
                params.expectedTenantId,
                params.question,
                params.history.answer,
                params.history.reasoning ?? null,
                params.history.visuals == null ? null : JSON.stringify(params.history.visuals),
                params.history.category ?? null,
                params.requestKeyHash ?? null,
            ],
            { statementTimeoutMs: REVIEW_STATEMENT_TIMEOUT_MS },
        );
        return result.rows[0] ?? null;
    } catch (error) {
        // Do not log SQL text, parameter values, or database detail fields: they may contain private evidence.
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        logger.warn('Knowledge review write failed; checking commit outcome', {
            sqlstate: typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'unknown',
        });
        return confirmKnowledgeReview(reviewId, params.userId, params.expectedTenantId);
    }
}

/** Atomically persist safe history and a private review where current farmer scope requires one. */
export async function persistKnowledgeReview(params: KnowledgeReviewInput): Promise<PersistedKnowledgeReview | null> {
    if (params.requestKeyHash !== undefined && !/^[a-f0-9]{64}$/.test(params.requestKeyHash)) return null;
    try {
        const row = await withReviewWriteSlot(() => writeKnowledgeReview(params, randomUUID()));
        if (!row) return null;
        if (row.request_conflict) return { id: null, reviewStatus: 'conflict' };
        if (!row.id) return null;
        return { id: row.id, reviewStatus: row.review_required ? 'pending' : 'not_required' };
    } catch {
        logger.warn('Could not persist knowledge review and safe history');
        return null;
    }
}

/** Compatibility adapter for callers specifically checking whether a farmer review was queued. */
export async function enqueueKnowledgeReview(params: KnowledgeReviewInput): Promise<string | null> {
    if (!params.expectedTenantId) return null;
    const result = await persistKnowledgeReview(params);
    return result?.reviewStatus === 'pending' ? result.id : null;
}
