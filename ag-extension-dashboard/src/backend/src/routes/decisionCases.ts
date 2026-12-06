import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authorize } from '@/middleware/authorize';
import { validate } from '@/middleware/validate';
import { query, withTransaction } from '@/services/databaseService';
import { canSeeFarmer, farmerScopeSql, type ScopePrincipal } from '@/services/access/farmerScope';
import { safeError } from '@/utils/safeResponse';
import { logger } from '@/utils/logger';
import { appendChainedAuditEntry } from '@/services/audit/auditChain';
import { transitionDecisionCase, type DecisionEventKind } from '@/services/decisionCases/policy';

const router = Router();
router.use(authorize(['admin', 'regional_manager', 'extension_officer']));

const linkedTables = new Set([
  'diagnosis_events', 'recommendation_reviews', 'visits',
  'recommendation_outcomes', 'advice_followups',
]);
type Principal = ScopePrincipal;
const principalOf = (req: Request) => req.user as Principal;

interface CaseRow {
  id: string;
  farmer_id: string;
  field_id: string | null;
  crop: string;
  problem: string;
  status: string;
  outcome_grade: number | null;
  opened_at: Date;
  closed_at: Date | null;
  tenant_id: string | null;
  district: string | null;
}

function fail(res: Response, error: unknown, action: string) {
  const message = error instanceof Error ? error.message : 'Unknown error';
  if (/already closed|requires outcomeGrade|requires a reason|belongs to another farmer|not found|inactive|not on the same farmer/i.test(message)) {
    return res.status(409).json({ success: false, error: message });
  }
  logger.error(`Decision case \${action} failed:`, error);
  return safeError(res, 500, `Could not \${action}`);
}

async function appendEvent(
  client: import('pg').PoolClient,
  params: {
    caseId: string;
    farmerId: string;
    kind: DecisionEventKind | 'opened';
    summary: string;
    detail?: Record<string, unknown>;
    actorId: string;
    actorRole: string;
    reference?: { table: string; id: string };
  },
) {
  const current = await client.query<{ status: string; opened_at: Date }>(
    'SELECT status, opened_at FROM decision_cases WHERE id = $1 FOR UPDATE',
    [params.caseId],
  );
  if (!current.rows[0]) throw new Error('Decision case not found');
  const status = current.rows[0].status as 'open' | 'advised' | 'acted' | 'closed' | 'abandoned';

  let reference: { table: string; id: string } | undefined;
  if (params.reference) {
    if (!linkedTables.has(params.reference.table)) throw new Error('Unsupported linked record type');
    const linked = await client.query<{ id: string }>(
      `SELECT id FROM \${params.reference.table} WHERE id = $1 AND farmer_id = $2`,
      [params.reference.id, params.farmerId],
    );
    if (!linked.rows[0]) throw new Error('Linked record not found or belongs to another farmer');
    reference = params.reference;
  }

  const detail: Record<string, unknown> = { ...(params.detail ?? {}) };
  let outcomeVisitVerified = false;
  if (params.kind === 'outcome') {
    if (reference?.table === 'visits') {
      const visit = await client.query<{ location_check: string | null; completed_at: Date | null }>(
        'SELECT location_check, completed_at FROM visits WHERE id = $1 AND farmer_id = $2',
        [reference.id, params.farmerId],
      );
      const row = visit.rows[0];
      outcomeVisitVerified = Boolean(
        row && row.location_check === 'on_farm' && row.completed_at
          && new Date(row.completed_at).getTime() >= new Date(current.rows[0].opened_at).getTime()
      );
      detail.verificationLevel = outcomeVisitVerified ? 'on_farm_visit' : 'unverified_visit';
    } else {
      detail.verificationLevel = reference?.table === 'recommendation_outcomes'
        ? 'recorded_outcome'
        : 'reported_unverified';
    }
  }
  const transition = params.kind === 'opened'
    ? { status, closed: false }
    : transitionDecisionCase(status, params.kind, detail);

  const head = await client.query<{ seq: number; entry_hash: string }>(
    'SELECT seq, entry_hash FROM decision_events WHERE case_id = $1 ORDER BY seq DESC LIMIT 1',
    [params.caseId],
  );
  const seq = Number(head.rows[0]?.seq ?? 0) + 1;
  const previousHash = head.rows[0]?.entry_hash ?? null;

  const inserted = await client.query(
    `INSERT INTO decision_events
       (case_id, seq, kind, ref_table, ref_id, detail, actor_key, actor_role, summary, created_at, prev_hash, entry_hash)
     VALUES
       ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,NOW(),$10,
        encode(sha256(convert_to(jsonb_build_array(
          $1::uuid, $2::integer, $10::text, $3::text, $4::text, $5::uuid,
          $6::jsonb, $7::uuid, $8::text, $9::text, NOW()::timestamp(6)
        )::text, 'UTF8')), 'hex'))
     RETURNING id, seq, kind, ref_table, ref_id, detail, actor_key, actor_role,
               summary, created_at, prev_hash, entry_hash`,
    [
      params.caseId, seq, params.kind, reference?.table ?? null, reference?.id ?? null,
      JSON.stringify(detail), params.actorId, params.actorRole, params.summary, previousHash,
    ],
  );

  if (transition.status !== status || transition.closed) {
    const outcomeVisitId = params.kind === 'outcome' && outcomeVisitVerified && reference?.table === 'visits'
      ? reference.id
      : null;
    await client.query(
      `UPDATE decision_cases
          SET status = $2,
              outcome_grade = COALESCE($3, outcome_grade),
              abandoned_reason = COALESCE($4, abandoned_reason),
              outcome_visit_id = COALESCE($5::uuid, outcome_visit_id),
              closed_at = CASE WHEN $6 THEN NOW() ELSE closed_at END
        WHERE id = $1`,
      [
        params.caseId, transition.status, transition.outcomeGrade ?? null,
        transition.abandonedReason ?? null, outcomeVisitId, transition.closed,
      ],
    );
  }
  const event = inserted.rows[0] as { seq: number; entry_hash: string };
  await appendChainedAuditEntry([
    params.actorId,
    params.actorRole,
    'decision_case_event',
    'POST',
    `/api/v1/decision-cases/${params.caseId}/events`,
    'decision_case',
    params.caseId,
    201,
    null,
    null,
    JSON.stringify({ caseId: params.caseId, sequence: event.seq, eventHash: event.entry_hash }),
  ], client);
  return inserted.rows[0];
}

const createSchema = z.object({
  farmerId: z.string().uuid(),
  fieldId: z.string().uuid().optional(),
  crop: z.string().trim().min(2).max(100),
  problem: z.string().trim().min(5).max(500),
});

router.post('/', validate({ body: createSchema }), async (req: Request, res: Response) => {
  const principal = principalOf(req);
  const body = req.body as z.infer<typeof createSchema>;
  try {
    if (!(await canSeeFarmer(principal, body.farmerId))) {
      return res.status(404).json({ success: false, error: 'Farmer not found' });
    }
    const created = await withTransaction(async client => {
      const farmerResult = await client.query(
        'SELECT id, tenant_id, district, is_active, is_demo FROM farmers WHERE id = $1 FOR SHARE',
        [body.farmerId],
      );
      const farmer = farmerResult.rows[0];
      if (!farmer || farmer.is_active === false || farmer.is_demo) {
        throw new Error('Farmer not found or inactive');
      }
      if (body.fieldId) {
        const field = await client.query(
          'SELECT id FROM fields WHERE id = $1 AND farmer_id = $2',
          [body.fieldId, body.farmerId],
        );
        if (!field.rows[0]) throw new Error('Field not found or belongs to another farmer');
      }
      const result = await client.query(
        `INSERT INTO decision_cases
           (tenant_id, farmer_id, field_id, district, crop, problem, opened_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, tenant_id, farmer_id, field_id, district, crop, problem,
                   status, outcome_grade, opened_at, closed_at`,
        [farmer.tenant_id, body.farmerId, body.fieldId ?? null, farmer.district,
          body.crop, body.problem, principal.userId],
      );
      const caseRow = result.rows[0] as CaseRow;
      await appendEvent(client, {
        caseId: caseRow.id,
        farmerId: body.farmerId,
        kind: 'opened',
        summary: `Case opened: \${body.problem}`,
        detail: { crop: body.crop, fieldId: body.fieldId ?? null },
        actorId: principal.userId,
        actorRole: principal.role,
      });
      return caseRow;
    });
    return res.status(201).json({ success: true, data: created });
  } catch (error) {
    return fail(res, error, 'open case');
  }
});

router.get('/', async (req: Request, res: Response) => {
  try {
    const principal = principalOf(req);
    const scope = await farmerScopeSql(principal, 'f', 1);
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    if (status && !['open', 'advised', 'acted', 'closed', 'abandoned'].includes(status)) {
      return res.status(400).json({ success: false, error: 'Invalid case status' });
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const params = [...scope.params];
    let statusSql = '';
    if (status) {
      params.push(status);
      statusSql = `AND c.status = $\${params.length}`;
    }
    params.push(limit);
    const { rows } = await query(
      `SELECT c.id, c.farmer_id, c.field_id, c.district, c.crop, c.problem, c.status,
              c.outcome_grade, c.opened_at, c.closed_at, c.tenant_id
         FROM decision_cases c JOIN farmers f ON f.id = c.farmer_id
        WHERE \${scope.sql} \${statusSql}
        ORDER BY c.opened_at DESC LIMIT $\${params.length}`,
      params,
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    return fail(res, error, 'list cases');
  }
});

router.get('/:id', async (req: Request, res: Response) => {
  try {
    const { rows } = await query<CaseRow>(
      'SELECT * FROM decision_cases WHERE id = $1',
      [req.params.id],
    );
    const caseRow = rows[0];
    if (!caseRow || !(await canSeeFarmer(principalOf(req), caseRow.farmer_id))) {
      return res.status(404).json({ success: false, error: 'Decision case not found' });
    }
    const events = await query(
      'SELECT * FROM decision_events WHERE case_id = $1 ORDER BY seq',
      [req.params.id],
    );
    return res.json({ success: true, data: { ...caseRow, events: events.rows } });
  } catch (error) {
    return fail(res, error, 'load case');
  }
});

const eventSchema = z.object({
  kind: z.enum(['observation', 'diagnosis', 'advice', 'review', 'visit', 'follow_up', 'action', 'outcome', 'note', 'abandoned']),
  summary: z.string().trim().min(2).max(500),
  detail: z.record(z.string(), z.unknown()).optional(),
  reference: z.object({
    table: z.enum(['diagnosis_events', 'recommendation_reviews', 'visits', 'recommendation_outcomes', 'advice_followups']),
    id: z.string().uuid(),
  }).optional(),
});

router.post('/:id/events', validate({ body: eventSchema }), async (req: Request, res: Response) => {
  const principal = principalOf(req);
  const body = req.body as z.infer<typeof eventSchema>;
  try {
    const { rows } = await query<{ farmer_id: string }>(
      'SELECT farmer_id FROM decision_cases WHERE id = $1',
      [req.params.id],
    );
    const farmerId = rows[0]?.farmer_id;
    if (!farmerId || !(await canSeeFarmer(principal, farmerId))) {
      return res.status(404).json({ success: false, error: 'Decision case not found' });
    }
    const event = await withTransaction(async client => appendEvent(client, {
      caseId: req.params.id,
      farmerId,
      kind: body.kind,
      summary: body.summary,
      detail: body.detail,
      reference: body.reference,
      actorId: principal.userId,
      actorRole: principal.role,
    }));
    return res.status(201).json({ success: true, data: event });
  } catch (error) {
    return fail(res, error, 'append event');
  }
});

export default router;
