import { Router, Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { validate } from '@/middleware/validate';
import { authorize } from '@/middleware/authorize';
import { getBearerToken } from '@/middleware/authCookie';
import { query } from '@/services/databaseService';
import { executeWorkflowDelete, executeWorkflowOperation, executeWorkflowWrite, settleWorkflowWrite } from '@/services/workflowWriteIdentity';
import { logger } from '@/utils/logger';
import { safeError } from '@/utils/safeResponse';
import type { AuthenticatedRequestUser } from '@/types/rowTypes';

const router = Router();

// Protocols belong to an organisation: staff only, and only their own organisation's
// (administrators see every organisation). Reads were open to anyone before.
router.use(authorize(['admin', 'regional_manager', 'extension_officer']));
// A browser retry may outlive its login cookie. Never execute it for a different actor.
// Legacy clients without the binding keep the existing authenticated API contract.
router.use((req: Request, res: Response, next) => {
  res.setHeader('Cache-Control', 'no-store');
  const expectedActor = req.get('X-Workflow-Actor');
  const expectedRole = req.get('X-Workflow-Role');
  if ((expectedActor !== undefined && expectedActor !== req.user?.userId)
      || (expectedRole !== undefined && expectedRole !== req.user?.role)) {
    return safeError(res, 409, 'Workflow account changed; reopen the editor');
  }
  return next();
});

type AuthedRequest = Request & { user?: AuthenticatedRequestUser };
function expectedTenant(req: Request): string | null | undefined {
  const tenant = req.get('X-Workflow-Tenant');
  return tenant === 'none' ? null : tenant;
}
function workflowTokenHash(req: Request): string | undefined {
  const token = getBearerToken(req);
  return token ? createHash('sha256').update(token).digest('hex') : undefined;
}
function boundBrowser(req: Request): boolean {
  return req.get('X-Workflow-Actor') !== undefined;
}

// Roll out strict writes after legacy API consumers have migrated. The browser
// already sends keys and revisions; it must never fall back to unversioned writes.
function strictWorkflowWrites(req: Request): boolean {
  return process.env.REQUIRE_VERSIONED_WORKFLOW_WRITES === 'true'
    || boundBrowser(req) || expectedTenant(req) !== undefined;
}

/** Check the current account and organization in the actual statement. */
function accountScope(req: AuthedRequest, index: number, mutation: boolean) {
  const user = req.user;
  const actorId = '$' + index;
  const actorRole = '$' + (index + 1);
  const writable = mutation ? 'AND actor.is_demo IS FALSE' : '';
  const tenant = expectedTenant(req);
  const tenantParameter = '$' + (index + 2);
  const tenantPredicate = tenant === undefined ? '' : `AND actor.tenant_id::text IS NOT DISTINCT FROM ${tenantParameter}::text`;
  return {
    sql: `EXISTS (SELECT 1 FROM users AS actor
      WHERE actor.id = ${actorId} AND actor.is_active IS TRUE ${writable} ${tenantPredicate}
        AND (CASE WHEN actor.role = 'agent' THEN 'extension_officer' ELSE actor.role END) = ${actorRole}
        AND actor.role IN ('admin', 'regional_manager', 'extension_officer', 'agent')
        AND (actor.role = 'admin' OR (actor.tenant_id IS NOT NULL AND actor.tenant_id = advisory_workflows.tenant_id)))`,
    params: [user?.userId ?? null, mutation && user?.isDemo ? null : user?.role ?? null,
      ...(tenant === undefined ? [] : [tenant])],
  };
}

const requestKeySchema = z.string().uuid().optional();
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
  requestKey: requestKeySchema,
  title: z.string().min(3, 'Title must be at least 3 characters').max(255),
  description: z.string().optional().default(''),
  category: z.string().optional().default('general'),
  status: z.enum(['draft', 'published']).optional().default('draft'),
  stepsJson: z.union([z.array(z.record(z.string(), z.unknown())), z.record(z.string(), z.unknown())]).default([]),
});

const publishSnapshotSchema = z.object({
  requestKey: requestKeySchema,
  expectedVersion: expectedVersionSchema,
  title: z.string().min(3).max(255).optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  stepsJson: z.union([z.array(z.record(z.string(), z.unknown())), z.record(z.string(), z.unknown())]).optional(),
}).strict().optional();

const updateWorkflowSchema = z.object({
  requestKey: requestKeySchema,
  expectedVersion: expectedVersionSchema,
  title: z.string().min(3).max(255).optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
  stepsJson: z.union([z.array(z.record(z.string(), z.unknown())), z.record(z.string(), z.unknown())]).optional(),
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

    const tenant = accountScope(req, params.length + 1, false);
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
      const { requestKey, ...payload } = req.body as z.infer<typeof createWorkflowSchema>;
      const { title, description, category, status, stepsJson } = payload;
      if (strictWorkflowWrites(req) && !requestKey) return safeError(res, 400, 'Workflow request key required');

      const result = await executeWorkflowWrite<AdvisoryWorkflowRow>(user, requestKey, 'create', payload, async execute => {
      const { rows } = await execute<AdvisoryWorkflowRow>(
        `INSERT INTO advisory_workflows (title, description, category, status, version, steps_json, created_by, tenant_id, created_at, updated_at)
         SELECT $1::varchar, $2::text, $3::varchar, $4::varchar, 1, $5::jsonb, actor.id, actor.tenant_id, NOW(), NOW()
         FROM users AS actor
         WHERE actor.id = $6 AND actor.is_active IS TRUE AND actor.is_demo IS FALSE
           AND (CASE WHEN actor.role = 'agent' THEN 'extension_officer' ELSE actor.role END) = $7
           AND actor.role IN ('admin', 'regional_manager', 'extension_officer', 'agent')
           AND (actor.role = 'admin' OR actor.tenant_id IS NOT NULL)
         RETURNING *`,
        [title, description || null, category || 'general', status || 'draft', JSON.stringify(stepsJson),
          user?.userId ?? null, user?.isDemo ? null : user?.role ?? null]
      );

      return rows[0];
      }, expectedTenant(req), workflowTokenHash(req));
      if (result.kind === 'conflict') return safeError(res, 409, 'Workflow request already used or no longer current');
      if (result.kind !== 'ok') {
        return safeError(res, 403, 'Advisory workflow creation unavailable');
      }

      const created = result.row;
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
 * POST /api/v1/workflows/write-receipt — Read a current committed receipt.
 * Keep the opaque key out of URLs; never return historical protocol content.
 * An absent read-only receipt does not prove failure. Explicit settle:true
 * atomically retires an unknown key or recovers its committed revision.
 */
router.post('/write-receipt',
  validate({ body: z.object({ requestKey: z.string().uuid(), settle: z.literal(true).optional() }).strict() }),
  async (req: AuthedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (req.body.settle === true) {
        const result = await settleWorkflowWrite(req.user, req.body.requestKey, expectedTenant(req), workflowTokenHash(req));
        if (result.kind === 'conflict') return safeError(res, 409, 'Workflow account changed; reopen the editor');
        if (result.kind !== 'ok') return safeError(res, 404, 'Current workflow receipt unavailable');
        return res.json({ success: true, data: result.row });
      }
      const keyHash = createHash('sha256').update(req.body.requestKey).digest('hex');
      const scope = accountScope(req, 2, true);
      const result = await executeWorkflowOperation(req.user, async execute => {
        const { rows } = await execute<{ id: string; version: number; status: string }>(
          `SELECT advisory_workflows.id, advisory_workflows.version, advisory_workflows.status
           FROM advisory_workflow_write_identities AS receipt
           JOIN advisory_workflows ON advisory_workflows.id = receipt.workflow_id
             AND advisory_workflows.version = receipt.workflow_version
           WHERE receipt.request_key_hash = $1 AND receipt.created_by = $2 AND ${scope.sql}
           FOR SHARE OF advisory_workflows`,
          [keyHash, ...scope.params],
        );
        return rows[0];
      }, expectedTenant(req), workflowTokenHash(req));
      if (result.kind !== 'ok') return safeError(res, 404, 'Current workflow receipt unavailable');
      return res.json({ success: true, data: result.row });
    } catch {
      logger.error('Failed to retrieve current workflow receipt');
      return safeError(res, 500, 'Failed to retrieve workflow receipt');
    }
  }
);

/**
 * GET /api/v1/workflows/:id — Get a single advisory workflow by ID
 */
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const tenant = accountScope(req, 2, false);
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
      const { requestKey, ...payload } = req.body as z.infer<typeof updateWorkflowSchema>;
      const { title, description, category, status, stepsJson, expectedVersion } = payload;
      if (strictWorkflowWrites(req) && !requestKey) return safeError(res, 400, 'Workflow request key required');
      if (requestKey && expectedVersion === undefined) return safeError(res, 400, 'Expected version required for keyed writes');
      const scope = accountScope(req, 8, true);
      // One row-level update: omitted fields stay unchanged, even after another
      // writer commits; a versioned caller cannot overwrite a newer revision.
      const result = await executeWorkflowWrite<AdvisoryWorkflowRow>(req.user, requestKey, 'update', { id, ...payload }, async execute => {
      const { rows } = await execute<AdvisoryWorkflowRow>(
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

      return rows[0];
      }, expectedTenant(req), workflowTokenHash(req));
      if (result.kind === 'conflict') return safeError(res, 409, 'Workflow request already used or no longer current');
      if (result.kind !== 'ok') return unavailable(res, expectedVersion);
      return res.json({ success: true, data: mapAdvisoryWorkflow(result.row) });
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
      const { requestKey, ...snapshot } = (req.body as z.infer<typeof publishSnapshotSchema>) ?? {};
      const expectedVersion = snapshot.expectedVersion;
      if (strictWorkflowWrites(req) && !requestKey) return safeError(res, 400, 'Workflow request key required');
      if (requestKey && expectedVersion === undefined) return safeError(res, 400, 'Expected version required for keyed writes');
      const hasSnapshot = snapshot !== undefined && Object.keys(snapshot).some(key => key !== 'expectedVersion');
      if (snapshot && hasSnapshot && (snapshot.title === undefined || snapshot.description === undefined
          || snapshot.category === undefined || snapshot.stepsJson === undefined)) {
        return safeError(res, 400, 'Complete workflow snapshot required');
      }
      const scope = accountScope(req, hasSnapshot ? 7 : 3, true);
      const result = await executeWorkflowWrite<AdvisoryWorkflowRow>(req.user, requestKey, 'publish', { id, ...snapshot }, async execute => {
      const { rows } = await execute<AdvisoryWorkflowRow>(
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

      return rows[0];
      }, expectedTenant(req), workflowTokenHash(req));
      if (result.kind === 'conflict') return safeError(res, 409, 'Workflow request already used or no longer current');
      if (result.kind !== 'ok') return unavailable(res, expectedVersion);
      const published = result.row;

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
      const versionHeader = req.get('X-Workflow-Version');
      const requestKey = req.get('X-Workflow-Request-Key');
      if ((strictWorkflowWrites(req) || requestKey !== undefined) && !z.string().uuid().safeParse(requestKey).success) {
        return safeError(res, 400, 'Workflow request key required for deletion');
      }
      const expectedVersion = versionHeader === undefined ? undefined : Number(versionHeader);
      if ((strictWorkflowWrites(req) || versionHeader !== undefined || requestKey !== undefined)
          && (!versionHeader || !/^[1-9][0-9]*$/.test(versionHeader)
              || !Number.isSafeInteger(expectedVersion) || (expectedVersion ?? 0) > 2147483647)) {
        return safeError(res, 400, 'Expected version required for workflow deletion');
      }
      const scope = accountScope(req, 3, true);
      const result = await executeWorkflowDelete(req.user, requestKey, id, expectedVersion, async execute => {
        const { rows } = await execute<{ id: string }>(
          `DELETE FROM advisory_workflows WHERE id = $1 AND ($2::integer IS NULL OR version = $2) AND ${scope.sql} RETURNING id`,
          [id, expectedVersion ?? null, ...scope.params],
        );
        return rows[0];
      }, expectedTenant(req), workflowTokenHash(req));

      if (result.kind !== 'ok') {
        return unavailable(res, expectedVersion);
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
