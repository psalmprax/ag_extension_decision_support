import { Router, Request, Response } from 'express';
import { authorize } from '@/middleware/authorize';
import { requireSystemAdmin } from '@/middleware/requireSystemAdmin';
import { validate } from '@/middleware/validate';
import { regionalArtifactSchema, ingestRegionalArtifact, listRegionalArtifactRuns, ArtifactIngestionError } from '@/services/data/regionalArtifactIngestion';
import { providerRetrievalSchema, retrieveRegionalArtifact } from '@/services/data/providerArtifactRetrieval';
import { withTransaction } from '@/services/databaseService';
import { appendChainedAuditEntry } from '@/services/audit/auditChain';
import { assessSourceUseWithRegistry, latestRegisteredSourcePolicies, listRegisteredSourcePolicies, SOURCE_USES, type RegisteredPolicyRow } from '@/services/dataSourceRegistryService';
import { resolveSourcePolicy, SOURCE_POLICIES } from '@/services/agroDecisionIntelligence';
import { safeError } from '@/utils/safeResponse';
import { logger } from '@/utils/logger';
import type { SourceUse, SourcePolicy } from '@/services/agroDecisionIntelligence';

const router = Router();
router.use(authorize(['admin']));

const ALLOWED_USES = new Set<SourceUse>([
  'commercial_service', 'advisory_context', 'local_farm_decision',
  'model_training', 'persistent_storage', 'redistribution',
]);
const SCALES = new Set<SourcePolicy['maximumDecisionScale']>([
  'farm', 'regional', 'national', 'research_only',
]);

function boundedText(value: unknown, max: number, min = 1): value is string {
  return typeof value === 'string' && value.trim().length >= min && value.length <= max;
}

function httpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function userOf(req: Request): { id: string; role: string; isDemo: boolean } | null {
  const user = req.user;
  if (!user?.userId || !user.role) return null;
  return { id: user.userId, role: user.role, isDemo: user.isDemo === true };
}

/**
 * GET /data-source-policies/policies
 * Shows immutable licence decisions and their review provenance to administrators.
 */
router.get('/policies', async (req: Request, res: Response) => {
  try {
    const user = userOf(req);
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    if (user.isDemo) return res.status(403).json({ success: false, error: 'Demo accounts cannot review data-source rights' });
    const data = await listRegisteredSourcePolicies();
    return res.json({ success: true, data });
  } catch (error) {
    logger.error('List data-source policies failed:', error);
    return safeError(res, 500, 'Failed to load data-source policies');
  }
});

/** One source as the administrator screen shows it: what the platform may do with it now, and why. */
interface SourceOverview {
  id: string;
  name: string;
  licence: string;
  licenceUrl: string;
  sourceUrl: string;
  attribution: string;
  maximumDecisionScale: SourcePolicy['maximumDecisionScale'];
  /** The decision every feature gets for each use, from the same check the features make (a decision for one farm checked at farm scale). */
  uses: Array<{ use: SourceUse; allowed: boolean; reason: string }>;
  /** The newest recorded rights version, if any (active, superseded, revoked or expired). */
  latest: {
    productVersion: string;
    status: string;
    reviewedAt: string;
    expiresAt: string | null;
    publisherPermissionReference: string;
    rightsVerified: boolean;
    permittedUses: string[];
  } | null;
  versions: number;
}

function latestOf(row: RegisteredPolicyRow | undefined): SourceOverview['latest'] {
  if (!row) return null;
  const permitted = Array.isArray(row.permitted_uses) ? row.permitted_uses.filter((use): use is string => typeof use === 'string') : [];
  return {
    productVersion: row.product_version,
    status: row.status,
    reviewedAt: new Date(row.reviewed_at).toISOString(),
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    publisherPermissionReference: row.publisher_permission_reference,
    rightsVerified: row.rights_verified,
    permittedUses: permitted,
  };
}

/**
 * GET /data-source-policies/sources
 * Every source the platform knows (the built-in catalogue and any recorded only here), with
 * the decision each use gets right now and the newest recorded rights version.
 */
router.get('/sources', async (req: Request, res: Response) => {
  try {
    const user = userOf(req);
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    if (user.isDemo) return res.status(403).json({ success: false, error: 'Demo accounts cannot review data-source rights' });
    const bySource = new Map((await latestRegisteredSourcePolicies()).map(row => [row.source_id, row]));

    const catalogue = SOURCE_POLICIES.map(policy => ({
      id: policy.id, name: policy.name, licence: policy.licence, licenceUrl: policy.licenceUrl,
      sourceUrl: policy.sourceUrl, attribution: policy.attribution, maximumDecisionScale: policy.maximumDecisionScale,
    }));
    const recordedOnly = [...bySource.entries()]
      .filter(([id]) => !SOURCE_POLICIES.some(policy => policy.id === id))
      .map(([id, row]) => ({
        id, name: row.source_name, licence: row.licence, licenceUrl: row.licence_url,
        sourceUrl: row.source_url, attribution: row.attribution, maximumDecisionScale: row.maximum_decision_scale,
      }));

    const data: SourceOverview[] = [];
    for (const source of [...catalogue, ...recordedOnly]) {
      const uses = await Promise.all(SOURCE_USES.map(async use => {
        // A decision for one farm is only ever asked at farm scale: a regional product is refused there.
        const decision = await assessSourceUseWithRegistry(source.id, use, use === 'local_farm_decision' ? 'farm' : undefined);
        return { use, allowed: decision.allowed, reason: decision.reason };
      }));
      const row = bySource.get(source.id);
      data.push({ ...source, uses, latest: latestOf(row), versions: row?.versions ?? 0 });
    }
    return res.json({ success: true, data });
  } catch (error) {
    logger.error('List data sources failed:', error);
    return safeError(res, 500, 'Failed to load data sources');
  }
});

/**
 * POST /data-source-policies/policies
 * Records one new, versioned publisher/product rights decision. The API does not
 * determine legal permission itself: the administrator must supply the publisher's
 * licence/permission reference and a substantive review note. Existing versions are
 * retained and marked superseded for auditability.
 */
router.post('/policies', requireSystemAdmin, async (req: Request, res: Response) => {
  try {
    const user = userOf(req);
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    if (user.isDemo) return res.status(403).json({ success: false, error: 'Demo accounts cannot approve data-source rights' });

    const body = req.body as Record<string, unknown>;
    const {
      sourceId, sourceName, productVersion, licence, licenceUrl, sourceUrl,
      publisherPermissionReference, rightsVerified, permittedUses, attribution,
      restrictions, maximumDecisionScale, reviewNotes, expiresAt,
    } = body;

    const rawSourceId = typeof sourceId === 'string' ? sourceId.trim().toLowerCase() : '';
    const canonicalSourceId = resolveSourcePolicy(rawSourceId)?.id ?? rawSourceId;
    if (!/^[a-z0-9][a-z0-9._-]{1,79}$/.test(canonicalSourceId) ||
        !boundedText(sourceName, 200) || !boundedText(productVersion, 120) ||
        !boundedText(licence, 160) || !httpsUrl(licenceUrl) || !httpsUrl(sourceUrl) ||
        !httpsUrl(publisherPermissionReference) || typeof rightsVerified !== 'boolean' ||
        !Array.isArray(permittedUses) || permittedUses.some(value => typeof value !== 'string' || !ALLOWED_USES.has(value as SourceUse)) ||
        !boundedText(attribution, 1000) || !Array.isArray(restrictions) ||
        restrictions.length > 30 || restrictions.some(value => !boundedText(value, 500)) ||
        typeof maximumDecisionScale !== 'string' || !SCALES.has(maximumDecisionScale as SourcePolicy['maximumDecisionScale']) ||
        !boundedText(reviewNotes, 2000, 20)) {
      return res.status(400).json({
        success: false,
        error: 'Provide a canonical source ID, exact product/version, HTTPS licence/source/permission URLs, permitted uses, attribution, restrictions, scale and a review note of at least 20 characters.',
      });
    }

    let expiry: Date | null = null;
    if (expiresAt !== undefined && expiresAt !== null) {
      if (typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))) {
        return res.status(400).json({ success: false, error: 'expiresAt must be a valid ISO date or null' });
      }
      expiry = new Date(expiresAt);
      if (expiry.getTime() <= Date.now()) {
        return res.status(400).json({ success: false, error: 'expiresAt must be in the future' });
      }
    }

    const record = await withTransaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [canonicalSourceId]);
      await client.query(
        `UPDATE data_source_policies SET status = 'superseded'
          WHERE source_id = $1 AND status = 'active'`,
        [canonicalSourceId],
      );
      const inserted = await client.query(
        `INSERT INTO data_source_policies (
           source_id, source_name, product_version, licence, licence_url, source_url,
           publisher_permission_reference, rights_verified, permitted_uses, attribution,
           restrictions, maximum_decision_scale, review_notes, reviewed_by, reviewed_at, expires_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10,
           $11::jsonb, $12, $13, $14, clock_timestamp(), $15
         )
         RETURNING id, source_id, source_name, product_version, licence, licence_url, source_url,
                   publisher_permission_reference, rights_verified, permitted_uses, attribution,
                   restrictions, maximum_decision_scale, review_notes, reviewed_by, reviewed_at,
                   expires_at, status`,
        [
          canonicalSourceId, sourceName.trim(), productVersion.trim(), licence.trim(),
          licenceUrl, sourceUrl, publisherPermissionReference, rightsVerified,
          JSON.stringify(rightsVerified ? permittedUses : []), attribution.trim(),
          JSON.stringify(restrictions.map(value => String(value).trim())),
          maximumDecisionScale, reviewNotes.trim(), user.id, expiry,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error('Data-source policy insert returned no row');
      await appendChainedAuditEntry([
        user.id, user.role, 'data_source_policy.created', 'POST', req.path,
        'data_source_policy', row.id, 201, req.ip || null, req.get('user-agent') || null, null,
      ], client);
      return row;
    });
    return res.status(201).json({ success: true, data: record });
  } catch (error) {
    const pgCode = (error as { code?: string }).code;
    if (pgCode === '23505') {
      return res.status(409).json({ success: false, error: 'That exact source/product version is already recorded; use a new version string.' });
    }
    logger.error('Create data-source policy failed:', error);
    return safeError(res, 500, 'Failed to record data-source policy');
  }
});

/** POST /data-source-policies/policies/:sourceId/revoke — deny new uses without deleting history. */
router.post('/policies/:sourceId/revoke', requireSystemAdmin, async (req: Request, res: Response) => {
  try {
    const user = userOf(req);
    if (!user) return res.status(401).json({ success: false, error: 'Authentication required' });
    if (user.isDemo) return res.status(403).json({ success: false, error: 'Demo accounts cannot revoke data-source rights' });
    const rawSourceId = req.params.sourceId.trim().toLowerCase();
    const sourceId = resolveSourcePolicy(rawSourceId)?.id ?? rawSourceId;
    if (!/^[a-z0-9][a-z0-9._-]{1,79}$/.test(sourceId)) {
      return res.status(400).json({ success: false, error: 'Invalid source ID' });
    }
    const result = await withTransaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [sourceId]);
      const updated = await client.query(
        `UPDATE data_source_policies SET status = 'revoked'
          WHERE source_id = $1 AND status = 'active'
          RETURNING id`,
        [sourceId],
      );
      if (!updated.rows.length) return null;
      await appendChainedAuditEntry([
        user.id, user.role, 'data_source_policy.revoked', 'POST', req.path,
        'data_source_policy', sourceId, 200, req.ip || null, req.get('user-agent') || null, null,
      ], client);
      return { sourceId, revokedVersions: updated.rows.length };
    });
    if (!result) return res.status(404).json({ success: false, error: 'No active policy found' });
    return res.json({ success: true, data: result });
  } catch (error) {
    logger.error('Revoke data-source policy failed:', error);
    return safeError(res, 500, 'Failed to revoke data-source policy');
  }
});

// Public regional source artifacts only; never a farm's precise location or private data.
router.post('/ingestions', requireSystemAdmin, validate({ body: regionalArtifactSchema }), async (req: Request, res: Response) => {
  try {
    const data = await ingestRegionalArtifact(req.user!.userId, req.body);
    return res.status(data.replayed ? 200 : 201).json({ success: true, data });
  } catch (error) {
    if (error instanceof ArtifactIngestionError) return res.status(error.status).json({ success: false, error: error.message });
    logger.error('Regional artifact ingestion failed:', error);
    return safeError(res, 500, 'Could not ingest regional artifact');
  }
});

router.post('/ingestions/fetch', requireSystemAdmin, validate({ body: providerRetrievalSchema }), async (req: Request, res: Response) => {
  try {
    const data=await retrieveRegionalArtifact(req.user!.userId,req.body);
    return res.status(data.replayed?200:201).json({success:true,data});
  } catch(error) {
    if(error instanceof ArtifactIngestionError) return res.status(error.status).json({success:false,error:error.message});
    logger.error('Provider artifact retrieval failed');
    return safeError(res,502,'Provider artifact could not be retrieved or validated');
  }
});

router.get('/ingestions', requireSystemAdmin, async (_req: Request, res: Response) => {
  try {
    return res.json({ success: true, data: await listRegionalArtifactRuns() });
  } catch (error) {
    logger.error('List regional artifact runs failed:', error);
    return safeError(res, 500, 'Could not list regional artifact runs');
  }
});

export default router;
