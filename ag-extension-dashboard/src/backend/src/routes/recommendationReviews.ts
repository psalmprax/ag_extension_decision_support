import { createHash } from 'node:crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { authorize, type UserRole } from '@/middleware/authorize';
import { query } from '@/services/databaseService';
import { getFarmerForPrincipal } from '@/services/dataGovernanceService';
import { logger } from '@/utils/logger';
import { safeError } from '@/utils/safeResponse';
import { viewerIsDemo } from '@/services/demoScope';
import { reviewAccessSql, reviewFarmerAccessSql } from '@/services/knowledge/reviewAccess';
import { addReviewedAnswerToKnowledge, validateReviewedAnswer } from '@/services/knowledge/reviewedAnswers';

const router = Router();
// Farmers may ask for a human to check advice they received (POST); listing and
// deciding reviews is for the officers and managers who do the checking.
router.use(authorize(['admin', 'regional_manager', 'extension_officer', 'farmer']));
const REVIEWER_ROLES: readonly UserRole[] = ['admin', 'regional_manager', 'extension_officer'];
function reviewersOnly(req: Request, res: Response, next: NextFunction): void {
  if (!req.user?.role || !REVIEWER_ROLES.includes(req.user.role as UserRole)) {
    res.status(403).json({ success: false, error: 'Only officers and managers can list or decide reviews' });
    return;
  }
  next();
}

const REVIEW_COLUMNS = `id, farmer_id, report_id, recommendation, confidence, evidence_status, trigger, status,
                disposition, created_by, reviewed_by, created_at, reviewed_at, knowledge_article_id, source_message_id, review_provenance`;

function principal(req: Request) {
  return req.user?.userId && req.user.role ? { userId: req.user.userId, role: req.user.role } : null;
}

router.get('/', reviewersOnly, async (req: Request, res: Response) => {
  try {
    const user = principal(req);
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    // The demo session may share a tenant with real users; it never sees their reviews.
    if (viewerIsDemo(req.user)) return res.json({ success: true, data: [] });
    const status = typeof req.query.status === 'string' ? req.query.status : 'pending';
    if (!['pending','approved','dismissed','escalated'].includes(status)) {
      return res.status(400).json({success:false,error:'Invalid review status'});
    }
    const requestedTenant=typeof req.query.tenantId==='string'?req.query.tenantId:null;
    const result=await query(
      `SELECT ${REVIEW_COLUMNS} FROM recommendation_reviews r
        WHERE r.status=$1 AND ($3::uuid IS NULL OR r.tenant_id=$3)
          AND ${reviewAccessSql('r','$2')} ORDER BY r.created_at ASC LIMIT 500`,
      [status,user.userId,requestedTenant]);
    return res.json({success:true,data:result.rows});
  } catch (error) {
    logger.error('List recommendation reviews error:', error);
    return safeError(res, 500, 'Failed to load recommendation reviews');
  }
});

function manualReviewKey(req: Request): {ok:true;hash:string|null}|{ok:false} {
  const rawKey = req.headers['x-idempotency-key'] ?? req.headers['idempotency-key'];
  if (rawKey === undefined) return {ok:true,hash:null};
  if (typeof rawKey !== 'string' || !rawKey.trim() || rawKey.length > 256) return {ok:false};
  return {ok:true,hash:createHash('sha256').update(rawKey).digest('hex')};
}

async function replayManualReview(res: Response, userId: string, keyHash: string, payloadHash: string, tenantId: string | null) {
  // A separate statement sees the committed winner after a concurrent insert.
  // Never replay cached sensitive content without checking current scope.
  const replay = await query(
    `SELECT r.id,r.farmer_id,r.report_id,r.recommendation,r.confidence,r.evidence_status,r.trigger,r.status,r.created_at
       FROM recommendation_reviews r JOIN farmers f ON f.id=r.farmer_id JOIN users u ON u.id=r.created_by
      WHERE r.created_by=$1 AND r.request_key_hash=$2 AND r.request_payload_hash=$3
        AND r.tenant_id IS NOT DISTINCT FROM f.tenant_id AND r.tenant_id IS NOT DISTINCT FROM $4::uuid
        AND ${reviewFarmerAccessSql('f','u',true)}
        AND (r.report_id IS NULL OR EXISTS (SELECT 1 FROM reports rp WHERE rp.id=r.report_id AND rp.tenant_id IS NOT DISTINCT FROM f.tenant_id AND rp.generated_by=u.id))`,
    [userId,keyHash,payloadHash,tenantId]);
  if (replay.rows[0]) return res.status(200).json({success:true,data:replay.rows[0]});
  return res.status(409).json({success:false,error:'Review request could not be replayed'});
}

router.post('/', async (req: Request, res: Response) => {
  try {
    const user = principal(req);
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    const { farmerId, reportId, recommendation, confidence, evidenceStatus = 'no_verified_source' } = req.body as Record<string, unknown>;
    if (typeof farmerId !== 'string' || typeof recommendation !== 'string' || recommendation.trim().length < 3 || recommendation.length > 10000) {
      return res.status(400).json({ success: false, error: 'farmerId and recommendation are required' });
    }
    if (confidence !== undefined && (typeof confidence !== 'number' || confidence < 0 || confidence > 100)) {
      return res.status(400).json({ success: false, error: 'confidence must be between 0 and 100' });
    }
    if (!['verified_source', 'no_verified_source'].includes(String(evidenceStatus))) {
      return res.status(400).json({ success: false, error: 'Invalid evidence status' });
    }
    const farmer = await getFarmerForPrincipal(farmerId, user);
    if (!farmer) return res.status(403).json({ success: false, error: 'Access denied to farmer' });

    const identity = manualReviewKey(req);
    if (!identity.ok) return res.status(400).json({success:false,error:'Invalid idempotency key'});
    const keyHash = identity.hash;
    const values = [farmer.tenant_id, farmerId, typeof reportId === 'string' ? reportId : null, user.userId,
      recommendation.trim(), confidence ?? null, evidenceStatus, user.role === 'farmer' ? 'farmer_request' : null];
    const payloadHash = keyHash ? createHash('sha256').update(JSON.stringify(values)).digest('hex') : null;
    const result = await query(
      `WITH eligible AS MATERIALIZED (
         SELECT f.id FROM farmers f JOIN users u ON u.id=$4
          WHERE f.id=$2 AND f.tenant_id IS NOT DISTINCT FROM $1::uuid
            AND ${reviewFarmerAccessSql('f','u',true)}
            AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM reports rp WHERE rp.id=$3 AND rp.tenant_id IS NOT DISTINCT FROM f.tenant_id AND rp.generated_by=u.id))
          FOR SHARE OF f,u
       ), reserved AS (
         INSERT INTO manual_review_request_identities(created_by,request_key_hash)
         SELECT $4,$9 FROM eligible WHERE $9::varchar IS NOT NULL
         ON CONFLICT(created_by,request_key_hash) DO NOTHING RETURNING created_by
       )
       INSERT INTO recommendation_reviews
        (tenant_id, farmer_id, report_id, created_by, recommendation, confidence, evidence_status, trigger, request_key_hash, request_payload_hash)
       SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10 FROM eligible
        WHERE $9::varchar IS NULL OR EXISTS (SELECT 1 FROM reserved)
       RETURNING id, farmer_id, report_id, recommendation, confidence, evidence_status, trigger, status, created_at`,
      [...values,keyHash,payloadHash]
    );
    if (!result.rows[0] && keyHash && payloadHash) {
      return await replayManualReview(res, user.userId, keyHash, payloadHash, farmer.tenant_id);
    }
    if(!result.rows[0])return res.status(403).json({success:false,error:'Access denied to farmer or report'});
    return res.status(201).json({ success: true, data: result.rows[0] });
  } catch (error) {
    logger.error('Create recommendation review error:', error);
    return safeError(res, 500, 'Failed to create recommendation review');
  }
});

router.patch('/:id', reviewersOnly, async (req: Request, res: Response) => {
  try {
    const user = principal(req);
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    if(viewerIsDemo(req.user))return res.status(403).json({success:false,error:'Demo cannot decide reviews'});
    const { status, disposition } = req.body as Record<string, unknown>;
    if (!['approved', 'dismissed', 'escalated'].includes(String(status)) || typeof disposition !== 'string' || disposition.trim().length < 3 || disposition.length > 5000) {
      return res.status(400).json({ success: false, error: 'A valid status and disposition are required' });
    }

    const reviewTarget = await query<{ farmer_id: string | null; created_by: string }>(
      `SELECT farmer_id,created_by FROM recommendation_reviews r WHERE id=$1 AND status='pending' AND ${reviewAccessSql('r','$2')}`,
      [req.params.id,user.userId]
    );
    const farmerId = reviewTarget.rows[0]?.farmer_id;
    if (!farmerId || !(await getFarmerForPrincipal(farmerId, user))) {
      return res.status(404).json({ success: false, error: 'Pending review not found' });
    }
    // Four eyes: whoever put advice in the queue (including the officer whose
    // chat produced it) cannot also sign it off.
    if (reviewTarget.rows[0]!.created_by === user.userId) {
      return res.status(403).json({ success: false, error: 'You cannot review a recommendation you submitted' });
    }

    const result = await query(
      `UPDATE recommendation_reviews r
       SET status = $1, disposition = $2, reviewed_by = $3, reviewed_at = NOW()
       WHERE id = $4 AND status = 'pending' AND created_by <> $3 AND ${reviewAccessSql('r','$3')}
       RETURNING id, status, disposition, reviewed_by, reviewed_at`,
      [status, disposition.trim(), user.userId, req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ success: false, error: 'Pending review not found' });
    return res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    logger.error('Update recommendation review error:', error);
    return safeError(res, 500, 'Failed to update recommendation review');
  }
});

// Approved advice becomes a knowledge-base document, waiting for a manager's approval
// before it grounds any answer (see services/knowledge/reviewedAnswers).
router.post('/:id/knowledge-article', reviewersOnly, async (req: Request, res: Response) => {
  try {
    const user = principal(req);
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    if (viewerIsDemo(req.user)) {
      return res.status(403).json({ success: false, error: 'The demo cannot add to the knowledge base' });
    }
    const input = validateReviewedAnswer(req.body);
    if (!input.ok) return res.status(400).json({ success: false, error: input.error });

    const result = await addReviewedAnswerToKnowledge(req.params.id, input.value, user);
    if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    return res.status(201).json({ success: true, data: { knowledgeArticleId: result.articleId, pendingReview: true } });
  } catch (error) {
    logger.error('Add reviewed advice to knowledge base error:', error);
    return safeError(res, 500, 'Failed to add the advice to the knowledge base');
  }
});

export default router;
