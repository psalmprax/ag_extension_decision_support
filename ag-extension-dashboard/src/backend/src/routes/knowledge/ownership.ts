import { Router, Request, Response } from 'express';
import { authorize } from '@/middleware/authorize';
import { requireSystemAdmin } from '@/middleware/requireSystemAdmin';
import { knownPublisherOf, sourceGrounding, type GroundingDecision } from '@/services/knowledge/advisoryPolicy';
import { query, withTransaction } from '@/services/databaseService';
import { appendChainedAuditEntry } from '@/services/audit/auditChain';
import { isUuid } from '@/utils/uuid';
import { safeError } from '@/utils/safeResponse';
import { logger } from '@/utils/logger';

/**
 * Whose text an article is. Articles written in the knowledge editor are the organisation's own;
 * guides uploaded or collected from the web are another publisher's text, used in answers only once
 * that publisher's rights are recorded (knowledge/advisoryPolicy). The system administrator can say
 * a guide is the organisation's own text (its own manual, say), or take that back. Both are kept in
 * the audit log with the reason. A partner's recording keeps its partner's licence and is not listed.
 */
const router = Router();
// Saying text is the organisation's own is a licensing claim: the system administrator's, checked
// from the database on each request, and never the demo's.
const systemAdmin = [authorize(['admin']), requireSystemAdmin];

interface OwnershipRow {
  id: string;
  title: string;
  source: string | null;
  source_url: string | null;
  content_origin: string | null;
  updated_at: Date | string;
}

function adminOf(req: Request): { id: string; role: string } | null {
  const user = req.user;
  if (!user?.userId || user.role !== 'admin' || user.isDemo === true) return null;
  return { id: user.userId, role: user.role };
}

/** Whether the answers may use an article now, and whether they still could if it were not marked ours. */
async function groundingOf(row: OwnershipRow): Promise<{ now: GroundingDecision; ifNotOurs: GroundingDecision }> {
  const metadata = { source: row.source ?? undefined, sourceUrl: row.source_url ?? undefined };
  const ifNotOurs = await sourceGrounding(metadata);
  const now = row.content_origin === 'organisation' ? await sourceGrounding({ ...metadata, contentOrigin: 'organisation' }) : ifNotOurs;
  return { now, ifNotOurs };
}

/**
 * GET /knowledge/ownership?q= — the 50 most recently changed articles in use (by title), with whose
 * text each is and whether the answers use it, by the answers' own check.
 */
router.get('/ownership', ...systemAdmin, async (req: Request, res: Response) => {
  try {
    if (!adminOf(req)) return res.status(403).json({ success: false, error: 'Only the system administrator can see or change whose text an article is' });
    const raw = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
    const pattern = raw ? `%${raw.replace(/[\\%_]/g, character => `\\${character}`)}%` : null;
    const { rows } = await query<OwnershipRow>(
      `SELECT id, title, source, source_url, content_origin, updated_at
         FROM knowledge_articles
        WHERE NOT (COALESCE(tags, ARRAY[]::text[]) && ARRAY['unverified_scrape', 'pending_review']::text[])
          AND content_origin IS DISTINCT FROM 'partner_recording'
          AND ($1::text IS NULL OR title ILIKE $1)
        ORDER BY updated_at DESC NULLS LAST, id
        LIMIT 50`,
      [pattern],
    );
    const data = await Promise.all(rows.map(async row => {
      const { now, ifNotOurs } = await groundingOf(row);
      return {
        id: row.id,
        title: row.title,
        source: row.source,
        sourceUrl: row.source_url,
        ours: row.content_origin === 'organisation',
        updatedAt: new Date(row.updated_at).toISOString(),
        // The answers' own check: whether they use it now, why, and whether they still would without "ours".
        usedInAnswers: now.allowed,
        basis: now.basis,
        publisher: now.sourceId ?? ifNotOurs.sourceId ?? null,
        usedIfNotOurs: ifNotOurs.allowed,
        knownPublisherHost: knownPublisherOf({ source: row.source, sourceUrl: row.source_url }),
      };
    }));
    return res.json({ success: true, data });
  } catch (error) {
    logger.error('List article ownership failed:', error);
    return safeError(res, 500, 'Failed to list articles');
  }
});

/**
 * POST /knowledge/ownership/:id { ours: boolean, reason } — mark an article the organisation's own
 * text, or take that back. The reason (20–1000 characters) goes into the audit log.
 */
router.post('/ownership/:id', ...systemAdmin, async (req: Request, res: Response) => {
  try {
    const admin = adminOf(req);
    if (!admin) return res.status(403).json({ success: false, error: 'Only the system administrator can change whose text an article is' });
    const { id } = req.params;
    const { ours, reason, notThePublishersText } = req.body as { ours?: unknown; reason?: unknown; notThePublishersText?: unknown };
    if (!isUuid(id)) return res.status(404).json({ success: false, error: 'Article not found' });
    if (typeof ours !== 'boolean' || typeof reason !== 'string' || reason.trim().length < 20 || reason.length > 1000) {
      return res.status(400).json({ success: false, error: 'Say whether the text is the organisation\'s own (ours: true or false) and why, in at least 20 characters.' });
    }

    const outcome = await withTransaction(async client => {
      const { rows } = await client.query<{ content_origin: string | null; source: string | null; source_url: string | null }>(
        'SELECT content_origin, source, source_url FROM knowledge_articles WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!rows[0]) return { status: 404 as const };
      const before = rows[0].content_origin;
      if (before === 'partner_recording') return { status: 409 as const };
      // Text taken from a known publisher's site is theirs unless the administrator says otherwise, explicitly.
      const publisher = knownPublisherOf({ source: rows[0].source, sourceUrl: rows[0].source_url });
      if (ours && before !== 'organisation' && publisher && notThePublishersText !== true) return { status: 428 as const, publisher };
      const after = ours ? 'organisation' : null;
      if (before === after) return { status: 200 as const, changed: false, ours };
      await client.query('UPDATE knowledge_articles SET content_origin = $2, updated_at = NOW() WHERE id = $1', [id, after]);
      await appendChainedAuditEntry([
        admin.id, admin.role, ours ? 'knowledge_article.marked_own_text' : 'knowledge_article.own_text_withdrawn',
        'POST', req.originalUrl || req.path, 'knowledge_article', id, 200, req.ip || null, req.get('user-agent') || null,
        // The audit log screen shows _auditContext's justification as the reason.
        JSON.stringify({ from: before, to: after, _auditContext: { reasonCode: ours ? 'own_text' : 'not_own_text', justification: reason.trim() } }),
      ], client);
      return { status: 200 as const, changed: true, ours };
    });

    if (outcome.status === 404) return res.status(404).json({ success: false, error: 'Article not found' });
    if (outcome.status === 428) {
      return res.status(409).json({
        success: false, code: 'KNOWN_PUBLISHER', publisher: outcome.publisher,
        error: `This came from ${outcome.publisher}. Mark it as your own text only if your organisation wrote it (notThePublishersText: true).`,
      });
    }
    if (outcome.status === 409) {
      return res.status(409).json({ success: false, error: 'A partner\'s recording keeps its partner\'s licence; it cannot be marked as the organisation\'s own text.' });
    }
    return res.json({ success: true, data: { id, ours: outcome.ours, changed: outcome.changed } });
  } catch (error) {
    logger.error('Change article ownership failed:', error);
    return safeError(res, 500, 'Failed to change whose text the article is');
  }
});

export default router;
