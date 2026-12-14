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

// A failed COMMIT acknowledgement does not prove rollback. Confirm only the
// server-generated operation ID, under current authorization; never reinsert
// an uncertain write (which could recreate evidence erased in the meantime).
async function confirmKnowledgeReview(id: string, userId: string, expectedTenantId: string): Promise<string | null> {
    try {
        const result = await query<{ id: string }>(
            `SELECT r.id FROM recommendation_reviews r
              JOIN users u ON u.id = r.created_by
              JOIN farmers f ON f.id = r.farmer_id
              WHERE r.id = $1 AND r.created_by = $2 AND u.role = 'farmer'
                AND r.tenant_id = $3 AND r.tenant_id IS NOT DISTINCT FROM f.tenant_id
                AND ${reviewFarmerAccessSql('f','u',true)}
              FOR SHARE OF r,u,f`,
            [id, userId, expectedTenantId], { statementTimeoutMs: 500 },
        );
        return result.rows[0]?.id ?? null;
    } catch {
        logger.warn('Knowledge review commit could not be confirmed');
        return null;
    }
}

/** Queue a knowledge answer for a user-scoped human review, including cached answers. */
export async function enqueueKnowledgeReview(params: {
    userId: string;
    expectedTenantId: string | null;
    question: string;
    recommendation: string;
    trigger: ReviewTrigger;
    provenance?: { version: 1; origin: 'generated' | 'cached' | 'extractive'; candidateHash: string; deliveredHash: string; decisionHash: string; evidenceStatus: string };
}): Promise<string | null> {
    const expectedTenantId = params.expectedTenantId;
    if (!expectedTenantId) return null;
    const reviewId = randomUUID();
    try {
        const result = await withReviewWriteSlot(async () => {
            try {
                return await query<{ id: string }>(
            `INSERT INTO recommendation_reviews
               (tenant_id, farmer_id, created_by, recommendation, evidence_status, trigger, review_provenance, id)
             SELECT f.tenant_id, f.id, u.id, $2, 'no_verified_source', $3, $4::jsonb, $5
               FROM users u
               JOIN LATERAL (
                 SELECT profile.id, profile.tenant_id FROM farmers profile
                  WHERE profile.user_id = u.id AND ${reviewFarmerAccessSql('profile','u',true)}
                  ORDER BY profile.created_at DESC, profile.id
                  LIMIT 1 FOR SHARE OF profile
               ) f ON true
              WHERE u.id = $1 AND u.role = 'farmer' AND f.tenant_id = $6
              FOR SHARE OF u
             RETURNING id`,
            [
                params.userId,
                `Question:\n${params.question}\n\nAnswer:\n${params.recommendation}`,
                params.trigger,
                params.provenance ? JSON.stringify(params.provenance) : null,
                reviewId,
                expectedTenantId,
            ],
            { statementTimeoutMs: REVIEW_STATEMENT_TIMEOUT_MS },
                );
            } catch {
                const confirmed = await confirmKnowledgeReview(reviewId, params.userId, expectedTenantId);
                return { rows: confirmed ? [{ id: confirmed }] : [], rowCount: confirmed ? 1 : 0 };
            }
        });
        const id = result?.rows[0]?.id ?? null;
        if (id) logger.info(`Queued knowledge answer ${id} for agronomic review (${params.trigger})`);
        return id;
    } catch {
        logger.warn('Could not queue knowledge answer for review');
        return null;
    }
}
