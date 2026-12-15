import { Router, Request, Response } from 'express';
import { authorize } from '@/middleware/authorize';
import { query, withTransaction } from '@/services/databaseService';
import { appendChainedAuditEntry } from '@/services/audit/auditChain';
import { logger } from '@/utils/logger';
import { safeError } from '@/utils/safeResponse';
import { auditDataAction, getFarmerForPrincipal, principalFromRequest } from '@/services/dataGovernanceService';
import { reconcileUploadErasure } from '@/services/uploadErasure';

const router = Router();
router.use(authorize(['admin', 'regional_manager', 'extension_officer', 'farmer']));

function getPrincipal(req: Request) {
  return principalFromRequest(req.user ? { userId: req.user.userId, role: req.user.role, isDemo: req.user.isDemo } : undefined);
}

function validText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

router.get('/farmers/:farmerId/consents', async (req: Request, res: Response) => {
  try {
    const user = getPrincipal(req);
    const farmerId = req.params.farmerId;
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    if (!(await getFarmerForPrincipal(farmerId, user))) return res.status(403).json({ success: false, error: 'Access denied' });

    const result = await query(
      `SELECT id, purpose, version, status, metadata, consented_at, withdrawn_at
       FROM data_consents WHERE farmer_id = $1 ORDER BY consented_at DESC`,
      [farmerId]
    );
    return res.json({ success: true, data: result.rows });
  } catch (error) {
    logger.error('List consent records error:', error);
    return safeError(res, 500, 'Failed to list consent records');
  }
});

router.post('/farmers/:farmerId/consents', async (req: Request, res: Response) => {
  try {
    const user = getPrincipal(req);
    const farmerId = req.params.farmerId;
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    const farmer = await getFarmerForPrincipal(farmerId, user);
    if (!farmer) return res.status(403).json({ success: false, error: 'Access denied' });

    const { purpose, version, metadata = {} } = req.body as Record<string, unknown>;
    if (!validText(purpose, 120) || !validText(version, 40) || typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
      return res.status(400).json({ success: false, error: 'purpose, version, and object metadata are required' });
    }

    const result = await query(
      `WITH withdrawn AS (
         UPDATE data_consents SET status = 'superseded', withdrawn_at = NOW()
         WHERE farmer_id = $1 AND purpose = $2 AND status = 'granted'
       )
       INSERT INTO data_consents (tenant_id, farmer_id, recorded_by, purpose, version, status, metadata)
       VALUES ($3, $1, $4, $2, $5, 'granted', $6)
       RETURNING id, purpose, version, status, metadata, consented_at`,
      [farmerId, purpose.trim(), farmer.tenant_id, user.userId, version.trim(), JSON.stringify(metadata)]
    );
    const consent = result.rows[0];
    await auditDataAction(user, 'data_consent_granted', { farmerId, purpose: purpose.trim(), version: version.trim() });
    return res.status(201).json({ success: true, data: consent });
  } catch (error) {
    logger.error('Create consent record error:', error);
    return safeError(res, 500, 'Failed to record consent');
  }
});

router.delete('/farmers/:farmerId/consents/:consentId', async (req: Request, res: Response) => {
  try {
    const user = getPrincipal(req);
    const { farmerId, consentId } = req.params;
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    if (!(await getFarmerForPrincipal(farmerId, user))) return res.status(403).json({ success: false, error: 'Access denied' });

    const result = await query(
      `UPDATE data_consents SET status = 'withdrawn', withdrawn_at = COALESCE(withdrawn_at, NOW())
       WHERE id = $1 AND farmer_id = $2 AND status = 'granted'
       RETURNING id, purpose, status, withdrawn_at`,
      [consentId, farmerId]
    );
    if (!result.rows[0]) return res.status(404).json({ success: false, error: 'Active consent not found' });
    await auditDataAction(user, 'data_consent_withdrawn', { farmerId, consentId });
    return res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    logger.error('Withdraw consent error:', error);
    return safeError(res, 500, 'Failed to withdraw consent');
  }
});

router.get('/farmers/:farmerId/export', async (req: Request, res: Response) => {
  try {
    const user = getPrincipal(req);
    const farmerId = req.params.farmerId;
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    const farmer = await getFarmerForPrincipal(farmerId, user);
    if (!farmer) return res.status(403).json({ success: false, error: 'Access denied' });

    const [farmerResult, visits, consents, uploads] = await Promise.all([
      query(`SELECT id, first_name, last_name, phone, location, village, district, region,
                    country, farm_size_hectares, crops, language_preference, is_active,
                    created_at, updated_at
             FROM farmers WHERE id = $1`, [farmerId]),
      query(`SELECT id, visit_type, status, scheduled_at, started_at, completed_at,
                    duration_minutes, notes, outcomes, follow_up_required, created_at, updated_at
             FROM visits WHERE farmer_id = $1 ORDER BY created_at ASC`, [farmerId]),
      query(`SELECT id, purpose, version, status, metadata, consented_at, withdrawn_at
             FROM data_consents WHERE farmer_id = $1 ORDER BY consented_at ASC`, [farmerId]),
      query(`SELECT id, original_name, mime_type, size_bytes, sha256, status, created_at, deleted_at
             FROM upload_records WHERE farmer_id = $1 ORDER BY created_at ASC`, [farmerId]),
    ]);

    const caseTable = await query<{ available: boolean }>(
      `SELECT to_regclass('public.decision_cases') IS NOT NULL AS available`
    );
    let decisionCases: unknown[] = [];
    if (caseTable.rows[0]?.available) {
      const cases = await query(
        `SELECT c.id, c.tenant_id, c.farmer_id, c.field_id, c.district, c.crop, c.problem,
                c.status, c.outcome_grade, c.outcome_visit_id, c.abandoned_reason,
                c.opened_by, c.opened_at, c.closed_at,
                COALESCE(json_agg(json_build_object(
                  'id', e.id, 'seq', e.seq, 'kind', e.kind, 'refTable', e.ref_table,
                  'refId', e.ref_id, 'detail', e.detail, 'actorRole', e.actor_role,
                  'summary', e.summary, 'createdAt', e.created_at, 'prevHash', e.prev_hash,
                  'entryHash', e.entry_hash
                ) ORDER BY e.seq) FILTER (WHERE e.id IS NOT NULL), '[]'::json) AS events
           FROM decision_cases c LEFT JOIN decision_events e ON e.case_id = c.id
          WHERE c.farmer_id = $1 GROUP BY c.id ORDER BY c.opened_at ASC`,
        [farmerId]
      );
      decisionCases = cases.rows;
    }

    const exportResult = await query<{ id: string }>(
      `INSERT INTO data_export_requests (tenant_id, farmer_id, requested_by, status, completed_at)
       VALUES ($1, $2, $3, 'completed', NOW()) RETURNING id`,
      [farmer.tenant_id, farmerId, user.userId]
    );
    await auditDataAction(user, 'farmer_data_exported', { farmerId, exportId: exportResult.rows[0]?.id });

    return res.json({
      success: true,
      data: {
        exportId: exportResult.rows[0]?.id,
        generatedAt: new Date().toISOString(),
        farmer: farmerResult.rows[0] ?? null,
        visits: visits.rows,
        consents: consents.rows,
        uploads: uploads.rows,
        decisionCases,
      },
    });
  } catch (error) {
    logger.error('Farmer data export error:', error);
    return safeError(res, 500, 'Failed to export farmer data');
  }
});

router.delete('/farmers/:farmerId', async (req: Request, res: Response) => {
  try {
    const user = getPrincipal(req);
    const farmerId = req.params.farmerId;
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    const farmer = await getFarmerForPrincipal(farmerId, user);
    if (!farmer) return res.status(403).json({ success: false, error: 'Access denied' });
    if (req.body?.confirm !== true) {
      return res.status(400).json({ success: false, error: 'Deletion requires confirm: true' });
    }

    const result = await withTransaction(async client => {
      const locked = await client.query<{ id: string; is_active: boolean | null }>(
        'SELECT id, is_active FROM farmers WHERE id = $1 FOR UPDATE', [farmerId]
      );
      if (!locked.rows[0]) return null;

      // Delete case narratives before anonymising their farmer. The trigger retains
      // only content-free tombstones; a global audit anchor is committed atomically.
      const table = await client.query<{ available: boolean }>(
        `SELECT to_regclass('public.decision_cases') IS NOT NULL AS available`
      );
      if (table.rows[0]?.available) {
        const cases = await client.query<{ id: string }>(
          'SELECT id FROM decision_cases WHERE farmer_id = $1 ORDER BY id', [farmerId]
        );
        if (cases.rows.length) {
          await client.query(`SELECT set_config('app.case_deletion_reason', 'farmer_data_erasure', true)`);
          await client.query('DELETE FROM decision_cases WHERE farmer_id = $1', [farmerId]);
          await appendChainedAuditEntry([
            user.userId, user.role, 'farmer_decision_cases_erased', 'DELETE',
            req.path, 'decision_case_erasure', farmerId, 200,
            req.ip || null, req.get('user-agent') || null, null,
          ], client);
        }
      }

      await client.query(
        `UPDATE recommendation_reviews
            SET recommendation = '[deleted]', disposition = NULL
          WHERE farmer_id = $1`,
        [farmerId]
      );

      const anonymised = await client.query<{ id: string; is_active: boolean | null }>(
        `UPDATE farmers
         SET is_active = false, first_name = 'Deleted', last_name = 'Farmer', phone = NULL,
             location = NULL, village = NULL, district = NULL, yield_history = NULL,
             location_lat = NULL, location_lng = NULL, updated_at = NOW()
         WHERE id = $1
         RETURNING id, is_active`,
        [farmerId]
      );
      // Record the purge intent atomically with anonymisation. Also retry
      // historical logical deletions for which removal was never acknowledged.
      await client.query(
        `UPDATE upload_records SET status = 'deletion_pending'
          WHERE farmer_id = $1 AND (status <> 'deleted' OR purge_confirmed_at IS NULL)`,
        [farmerId]
      );
      return anonymised.rows[0] ?? null;
    });
    if (!result) return res.status(404).json({ success: false, error: 'Farmer not found' });

    await query(`UPDATE visits SET notes = NULL, outcomes = NULL, updated_at = NOW() WHERE farmer_id = $1`, [farmerId]);
    // The farmer's conversations: what they wrote and what was written to them. Messages are
    // withdrawn the way a sender withdraws one, so threads keep their shape and counts.
    const erased = await query(
      `UPDATE chat_messages
       SET content = '[deleted]', translated_content = NULL, entities = NULL, audio_url = NULL,
           metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb
       WHERE conversation_id IN (SELECT id FROM chat_conversations WHERE farmer_id = $1)
         AND content <> '[deleted]'`,
      [farmerId, JSON.stringify({ deletedAt: new Date().toISOString(), deletedBy: user.userId, erasure: true })]
    );
    const uploads = await reconcileUploadErasure({ farmerId, budgetMs: 5_000 });
    const pending = uploads.pending > 0;
    await auditDataAction(user, pending ? 'farmer_data_deletion_pending' : 'farmer_data_deleted', {
      farmerId, idempotent: farmer.is_active === false, purgedUploads: uploads.purged,
      pendingUploads: uploads.pending, erasedMessages: erased.rowCount ?? 0,
    });

    if (pending) {
      return res.status(202).json({ success: true, data: { farmerId, status: 'deletion_pending', pendingUploads: uploads.pending } });
    }
    return res.json({ success: true, data: { farmerId, status: 'deleted' } });
  } catch (error) {
    logger.error('Farmer data deletion error:', error);
    return safeError(res, 500, 'Failed to delete farmer data');
  }
});

export default router;
