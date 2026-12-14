import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { validate } from '@/middleware/validate';
import { authorize } from '@/middleware/authorize';
import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { safeError } from '@/utils/safeResponse';
import type { AuthenticatedRequestUser } from '@/types/rowTypes';

const router = Router();

// Protocols belong to an organisation: staff only, and only their own organisation's
// (administrators see every organisation). Reads were open to anyone before.
router.use(authorize(['admin', 'regional_manager', 'extension_officer']));

/** SQL condition limiting rows to the caller's organisation (none for administrators). */
async function tenantCondition(req: Request, nextIndex: number): Promise<{ sql: string; params: unknown[] }> {
  const user = (req as AuthedRequest).user;
  if (!user) return { sql: 'FALSE', params: [] };
  if (user.role === 'admin') return { sql: 'TRUE', params: [] };
  const { rows } = await query<{ tenant_id: string | null }>('SELECT tenant_id FROM users WHERE id = $1', [user.userId]);
  if (!rows[0]) return { sql: 'FALSE', params: [] };
  return { sql: `tenant_id IS NOT DISTINCT FROM ${nextIndex}`, params: [rows[0].tenant_id] };
}

type AuthedRequest = Request & { user?: AuthenticatedRequestUser };

/** Check the current account and organization in the actual mutation statement. */
function writeScope(req: AuthedRequest, index: number) {
  const user = req.user;
  return {
    sql: `EXISTS (SELECT 1 FROM users AS actor
      WHERE actor.id = ${index} AND actor.is_active IS TRUE AND actor.is_demo IS FALSE
        AND (CASE WHEN actor.role = 'agent' THEN 'extension_officer' ELSE actor.role END) = ${index + 1}
        AND actor.role IN ('admin', 'regional_manager', 'extension_officer', 'agent')
        AND (actor.role = 'admin' OR (actor.tenant_id IS NOT NULL AND actor.tenant_id = advisory_workflows.tenant_id)))`,
    params: [user?.userId ?? null, user?.isDemo ? null : user?.role ?? null],
  };
}

const expectedVersionSchema = z.number().int().min(1).max(2147483646).optional();

function unavailable(res: Response, expectedVersion?: number) {
  return expectedVersion === undefined
    ? safeError(res, 404, 'Advisory workflow not found')
    : safeError(res, 409, 'Advisory workflow changed or is unavailable; reload before retrying');
}

interface AdvisoryWorkflowRow {
  id: string;
  tenant_id: string | null;
  title: string;
  description: string | null;
  category: string;
  status: string;
  version: number;
  steps_json: unknown;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function mapAdvisoryWorkflow(row: AdvisoryWorkflowRow) {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    title: row.title,
    description: row.description,
    category: row.category,
    status: row.status,
    version: row.version,
    stepsJson: typeof row.steps_json === 'string' ? JSON.parse(row.steps_json) : (row.steps_json ?? []),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const createWorkflowSchema = z.object({
  title: z.string().min(3, 'Title must be at least 3 characters').max(255),
  description: z.string().optional().default(''),
  category: z.string().optional().default('general'),
  status: z.enum(['draft', 'published']).optional().default('draft'),
  stepsJson: z.union([z.array(z.record(z.string(), z.any())), z.record(z.string(), z.any())]).default([]),
});

const publishSnapshotSchema = z.object({
  expectedVersion: expectedVersionSchema,
  title: z.string().min(3).max(255).optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  stepsJson: z.union([z.array(z.record(z.string(), z.unknown())), z.record(z.string(), z.unknown())]).optional(),
}).strict().optional();

const updateWorkflowSchema = z.object({
  expectedVersion: expectedVersionSchema,
  title: z.string().min(3).max(255).optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
  stepsJson: z.union([z.array(z.record(z.string(), z.any())), z.record(z.string(), z.any())]).optional(),
});

/**
 * GET /api/v1/workflows — List all advisory workflows
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const status = req.query.status as string | undefined;
    const category = req.query.category as string | undefined;
    const limit = Math.min(parseInt((req.query.limit as string) || '50', 10), 100);
    const offset = Math.max(parseInt((req.query.offset as string) || '0', 10), 0);

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (status) {
      params.push(status);
      conditions.push(`status = $${params.length}`);
    }

    if (category) {
      params.push(category);
      conditions.push(`category = $${params.length}`);
    }

    const tenant = await tenantCondition(req, params.length + 1);
    params.push(...tenant.params);
    conditions.push(tenant.sql);
    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    params.push(limit);
    const limitParam = `$${params.length}`;
    params.push(offset);
    const offsetParam = `$${params.length}`;

    const sql = `
      SELECT * FROM advisory_workflows
      ${whereClause}
      ORDER BY updated_at DESC
      LIMIT ${limitParam} OFFSET ${offsetParam}
    `;

    const { rows } = await query<AdvisoryWorkflowRow>(sql, params);
    return res.json({
      success: true,
      data: rows.map(mapAdvisoryWorkflow),
      limit,
      offset,
    });
  } catch (error) {
    logger.error('Failed to list advisory workflows:', error);
    return safeError(res, 500, 'Failed to list advisory workflows');
  }
});

/**
 * POST /api/v1/workflows — Create a new advisory workflow
 */
router.post(
  '/',
  authorize(['admin', 'regional_manager', 'extension_officer']),
  validate({ body: createWorkflowSchema }),
  async (req: AuthedRequest, res: Response) => {
    try {
      const user = req.user;
      const { title, description, category, status, stepsJson } = req.body;

      const { rows } = await query<AdvisoryWorkflowRow>(
        `INSERT INTO advisory_workflows (title, description, category, status, version, steps_json, created_by, tenant_id, created_at, updated_at)
         SELECT $1, $2, $3, $4, 1, $5, actor.id, actor.tenant_id, NOW(), NOW()
         FROM users AS actor
         WHERE actor.id = $6 AND actor.is_active IS TRUE AND actor.is_demo IS FALSE
           AND (CASE WHEN actor.role = 'agent' THEN 'extension_officer' ELSE actor.role END) = $7
           AND actor.role IN ('admin', 'regional_manager', 'extension_officer', 'agent')
           AND (actor.role = 'admin' OR actor.tenant_id IS NOT NULL)
         RETURNING *`,
        [title, description || null, category || 'general', status || 'draft', JSON.stringify(stepsJson),
          user?.userId ?? null, user?.isDemo ? null : user?.role ?? null]
      );

      const created = rows[0];
      if (!created) {
        return safeError(res, 403, 'Advisory workflow creation unavailable');
      }

      logger.info('Created advisory workflow', { id: created.id, user: user?.userId });
      return res.status(201).json({
        success: true,
        data: mapAdvisoryWorkflow(created),
      });
    } catch {
      logger.error('Failed to create advisory workflow');
      return safeError(res, 500, 'Failed to create advisory workflow');
    }
  }
);

/**
 * GET /api/v1/workflows/:id — Get a single advisory workflow by ID
 */
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tenant = await tenantCondition(req, 2);
    const { rows } = await query<AdvisoryWorkflowRow>(
      `SELECT * FROM advisory_workflows WHERE id = $1 AND ${tenant.sql} LIMIT 1`,
      [id, ...tenant.params]
    );

    const workflow = rows[0];
    if (!workflow) {
      return res.status(404).json({ success: false, error: 'Advisory workflow not found' });
    }

    return res.json({
      success: true,
      data: mapAdvisoryWorkflow(workflow),
    });
  } catch (error) {
    logger.error('Failed to get advisory workflow:', error);
    return safeError(res, 500, 'Failed to get advisory workflow');
  }
});

/**
 * PUT /api/v1/workflows/:id — Update an advisory workflow
 */
router.put(
  '/:id',
  authorize(['admin', 'regional_manager', 'extension_officer']),
  validate({ body: updateWorkflowSchema }),
  async (req: AuthedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { title, description, category, status, stepsJson, expectedVersion } =
        req.body as z.infer<typeof updateWorkflowSchema>;
      const scope = writeScope(req, 8);
      // One row-level update: omitted fields stay unchanged, even after another
      // writer commits; a versioned caller cannot overwrite a newer revision.
      const { rows } = await query<AdvisoryWorkflowRow>(
        `UPDATE advisory_workflows
         SET title = COALESCE($2::varchar, title),
             description = COALESCE($3::text, description),
             category = COALESCE($4::varchar, category),
             status = COALESCE($5::varchar, status),
             steps_json = COALESCE($6::jsonb, steps_json),
             version = version + 1, updated_at = NOW()
         WHERE id = $1 AND ($7::integer IS NULL OR version = $7)
           AND ${scope.sql}
         RETURNING *`,
        [id, title ?? null, description ?? null, category ?? null, status ?? null,
          stepsJson === undefined ? null : JSON.stringify(stepsJson), expectedVersion ?? null, ...scope.params]
      );

      const updated = rows[0];
      if (!updated) return unavailable(res, expectedVersion);
      return res.json({ success: true, data: mapAdvisoryWorkflow(updated) });
    } catch {
      logger.error('Failed to update advisory workflow');
      return safeError(res, 500, 'Failed to update advisory workflow');
    }
  }
);

/**
 * POST /api/v1/workflows/:id/publish — Publish an advisory workflow and bump its version
 */
router.post(
  '/:id/publish',
  authorize(['admin', 'regional_manager', 'extension_officer']),
  validate({ body: publishSnapshotSchema }),
  async (req: AuthedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const snapshot = req.body as z.infer<typeof publishSnapshotSchema>;
      const expectedVersion = snapshot?.expectedVersion;
      const hasSnapshot = snapshot !== undefined && Object.keys(snapshot).some(key => key !== 'expectedVersion');
      if (snapshot && hasSnapshot && (snapshot.title === undefined || snapshot.description === undefined
          || snapshot.category === undefined || snapshot.stepsJson === undefined)) {
        return safeError(res, 400, 'Complete workflow snapshot required');
      }
      const scope = writeScope(req, hasSnapshot ? 7 : 3);
      const { rows } = await query<AdvisoryWorkflowRow>(
        hasSnapshot
          ? `UPDATE advisory_workflows
             SET title = $2, description = $3, category = $4, steps_json = $5,
                 status = 'published', version = version + 1, updated_at = NOW()
             WHERE id = $1 AND ($6::integer IS NULL OR version = $6) AND ${scope.sql}
             RETURNING *`
          : `UPDATE advisory_workflows
             SET status = 'published', version = version + 1, updated_at = NOW()
             WHERE id = $1 AND ($2::integer IS NULL OR version = $2) AND ${scope.sql}
             RETURNING *`,
        snapshot && hasSnapshot
          ? [id, snapshot.title, snapshot.description || null, snapshot.category, JSON.stringify(snapshot.stepsJson),
            expectedVersion ?? null, ...scope.params]
          : [id, expectedVersion ?? null, ...scope.params]
      );

      const published = rows[0];
      if (!published) return unavailable(res, expectedVersion);

      logger.info('Published advisory workflow', { id: published.id, version: published.version });
      return res.json({
        success: true,
        data: mapAdvisoryWorkflow(published),
      });
    } catch {
      logger.error('Failed to publish advisory workflow');
      return safeError(res, 500, 'Failed to publish advisory workflow');
    }
  }
);

/**
 * DELETE /api/v1/workflows/:id — Delete or archive an advisory workflow
 */
router.delete(
  '/:id',
  authorize(['admin', 'regional_manager', 'extension_officer']),
  async (req: AuthedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const scope = writeScope(req, 2);
      const { rowCount } = await query(
        `DELETE FROM advisory_workflows WHERE id = $1 AND ${scope.sql}`,
        [id, ...scope.params]
      );

      if (rowCount === 0) {
        return res.status(404).json({ success: false, error: 'Advisory workflow not found' });
      }

      return res.json({
        success: true,
        message: 'Advisory workflow deleted successfully',
      });
    } catch (error) {
      logger.error('Failed to delete advisory workflow:', error);
      return safeError(res, 500, 'Failed to delete advisory workflow');
    }
  }
);

export default router;
