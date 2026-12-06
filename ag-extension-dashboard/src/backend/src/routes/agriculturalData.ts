import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authorize } from '@/middleware/authorize';
import { validate } from '@/middleware/validate';
import { query, withTransaction } from '@/services/databaseService';
import { safeError } from '@/utils/safeResponse';
import { logger } from '@/utils/logger';
import { ingestPointData } from '@/services/data/ingestion';

const router = Router();
router.use(authorize(['admin']));

router.get('/sources', async (_req: Request, res: Response) => {
  try {
    const { rows } = await query(
      \`SELECT source_key, provider, name, url, access_type, license_name, license_url,
              attribution_text, commercial_use_allowed, model_training_allowed,
              redistribution_allowed, license_review_status, license_reviewed_at,
              enabled, review_notes, updated_at
         FROM data_source_registry ORDER BY provider, name\`,
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    logger.error('List data sources failed:', error);
    return safeError(res, 500, 'Could not list data sources');
  }
});

const reviewSchema = z.object({
  licenseName: z.string().trim().min(2).max(200),
  licenseUrl: z.string().url().max(2000).nullable().optional(),
  attributionText: z.string().trim().max(2000).nullable().optional(),
  status: z.enum(['approved', 'restricted', 'blocked', 'review_required']),
  commercialUseAllowed: z.boolean().nullable(),
  modelTrainingAllowed: z.boolean().nullable(),
  redistributionAllowed: z.boolean().nullable(),
  decisionNote: z.string().trim().min(10).max(2000),
}).superRefine((value, ctx) => {
  if (value.status === 'approved' &&
      (value.commercialUseAllowed === null || value.modelTrainingAllowed === null || value.redistributionAllowed === null)) {
    ctx.addIssue({ code: 'custom', message: 'An approved licence review must explicitly decide all three use permissions' });
  }
});

router.post('/sources/:sourceKey/license-reviews', validate({ body: reviewSchema }), async (req: Request, res: Response) => {
  const body = req.body as z.infer<typeof reviewSchema>;
  const reviewerId = (req.user as { userId: string }).userId;
  try {
    const result = await withTransaction(async (client) => {
      const current = await client.query('SELECT source_key FROM data_source_registry WHERE source_key=$1 FOR UPDATE', [req.params.sourceKey]);
      if (!current.rows[0]) return null;
      await client.query(
        \`INSERT INTO data_source_license_reviews
          (source_key, reviewer_id, license_name, license_url, license_review_status,
           commercial_use_allowed, model_training_allowed, redistribution_allowed, attribution_text, decision_note)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)\`,
        [req.params.sourceKey, reviewerId, body.licenseName, body.licenseUrl ?? null, body.status,
         body.commercialUseAllowed, body.modelTrainingAllowed, body.redistributionAllowed,
         body.attributionText ?? null, body.decisionNote],
      );
      const enabled = body.status === 'approved' && body.commercialUseAllowed === true;
      const updated = await client.query(
        \`UPDATE data_source_registry
            SET license_name=$2, license_url=$3, license_review_status=$4,
                commercial_use_allowed=$5, model_training_allowed=$6, redistribution_allowed=$7,
                attribution_text=$8, license_reviewed_at=NOW(), license_reviewed_by=$9,
                review_notes=$10, enabled=$11, updated_at=NOW()
          WHERE source_key=$1
          RETURNING source_key, license_review_status, commercial_use_allowed,
                    model_training_allowed, redistribution_allowed, enabled, license_reviewed_at\`,
        [req.params.sourceKey, body.licenseName, body.licenseUrl ?? null, body.status,
         body.commercialUseAllowed, body.modelTrainingAllowed, body.redistributionAllowed,
         body.attributionText ?? null, reviewerId, body.decisionNote, enabled],
      );
      return updated.rows[0];
    });
    if (!result) return res.status(404).json({ success: false, error: 'Data source not found' });
    return res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Review data source licence failed:', error);
    return safeError(res, 500, 'Could not save licence review');
  }
});

const ingestionSchema = z.object({
  sourceKey: z.enum(['nasa-power', 'soilgrids']),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  country: z.string().trim().max(100).optional(),
  region: z.string().trim().max(120).optional(),
  crop: z.string().trim().max(100).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

router.post('/ingestions', validate({ body: ingestionSchema }), async (req: Request, res: Response) => {
  const principal = req.user as { userId: string };
  try {
    const result = await ingestPointData({ ...req.body, requestedBy: principal.userId });
    return res.status(202).json({ success: true, data: result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Ingestion failed';
    if (/not registered|not cleared|requires startDate|startDate must/i.test(message)) {
      return res.status(409).json({ success: false, error: message });
    }
    logger.error('Agricultural data ingestion request failed:', error);
    return safeError(res, 502, 'Agricultural data provider is unavailable or returned invalid data');
  }
});

router.get('/ingestions', async (req: Request, res: Response) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const { rows } = await query(
      \`SELECT r.id, r.source_key, s.name AS source_name, r.status, r.request_metadata,
              r.source_version, r.records_received, r.records_stored, r.records_rejected,
              r.error_summary, r.started_at, r.finished_at
         FROM data_ingestion_runs r JOIN data_source_registry s USING (source_key)
        ORDER BY r.started_at DESC LIMIT $1\`,
      [limit],
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    logger.error('List ingestion runs failed:', error);
    return safeError(res, 500, 'Could not list ingestion runs');
  }
});

export default router;
