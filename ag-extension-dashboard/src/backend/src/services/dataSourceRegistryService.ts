import { getPool, query } from '@/services/databaseService';
import {
  assessSourceUse,
  type SourcePolicy,
  type SourceUse,
  type SourceUseDecision,
  resolveSourcePolicy,
} from '@/services/agroDecisionIntelligence';
import { logger } from '@/utils/logger';

export const SOURCE_USES: readonly SourceUse[] = [
  'commercial_service',
  'advisory_context',
  'local_farm_decision',
  'model_training',
  'persistent_storage',
  'redistribution',
];

export interface RegisteredPolicyRow {
  source_id: string;
  source_name: string;
  product_version: string;
  licence: string;
  licence_url: string;
  source_url: string;
  publisher_permission_reference: string;
  rights_verified: boolean;
  permitted_uses: unknown;
  attribution: string;
  restrictions: unknown;
  maximum_decision_scale: SourcePolicy['maximumDecisionScale'];
  review_notes: string;
  reviewed_by: string;
  reviewed_at: Date | string;
  expires_at: Date | string | null;
  status: 'active' | 'superseded' | 'revoked';
}

function arrayOfStrings(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch { return []; }
  }
  return [];
}

function denied(
  sourceId: string,
  use: SourceUse,
  policy: SourcePolicy | null,
  reason: string,
): SourceUseDecision {
  return { sourceId, use, allowed: false, policy, reason, attribution: policy?.attribution ?? null };
}

function toPolicy(row: RegisteredPolicyRow): SourcePolicy {
  const permitted = new Set(arrayOfStrings(row.permitted_uses));
  const restrictions = arrayOfStrings(row.restrictions);
  return {
    id: row.source_id,
    name: row.source_name,
    version: row.product_version,
    licence: row.licence,
    licenceUrl: row.licence_url,
    sourceUrl: row.source_url,
    rightsVerified: row.rights_verified,
    allowed: Object.fromEntries(SOURCE_USES.map(use => [use, permitted.has(use)])) as Record<SourceUse, boolean>,
    attribution: row.attribution,
    restrictions,
    maximumDecisionScale: row.maximum_decision_scale,
    reviewedAt: new Date(row.reviewed_at).toISOString().slice(0, 10),
  };
}

/**
 * Prefer the latest administrator-reviewed publisher/product licence record. If the
 * registry cannot be queried, refuse use in production. The built-in catalogue
 * is available without a pool only to explicit development and test processes.
 */
export async function assessSourceUseWithRegistry(
  sourceId: string,
  use: SourceUse,
  scale?: 'farm' | 'regional' | 'national',
): Promise<SourceUseDecision> {
  const rawId = sourceId.trim().toLowerCase();
  const canonicalId = resolveSourcePolicy(rawId)?.id ?? rawId;
  const fallback = assessSourceUse(canonicalId, use, scale);
  if (!getPool()) {
    if (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development') return fallback;
    return denied(canonicalId, use, fallback.policy, 'The source rights registry could not be checked: database pool unavailable.');
  }

  let row: RegisteredPolicyRow | undefined;
  try {
    const result = await query<RegisteredPolicyRow>(
      `SELECT source_id, source_name, product_version, licence, licence_url, source_url,
              publisher_permission_reference, rights_verified, permitted_uses, attribution,
              restrictions, maximum_decision_scale, review_notes, reviewed_by, reviewed_at,
              expires_at, status
         FROM data_source_policies
        WHERE source_id = $1
        ORDER BY reviewed_at DESC, created_at DESC, id DESC
        LIMIT 1`,
      [canonicalId],
    );
    row = result.rows[0];
  } catch (error) {
    // Migrations can be deployed separately from the API; do not make an older
    // release unusable, and never convert this error into permission for an unknown source.
    logger.warn('Source policy registry unavailable; refusing use until the latest rights status can be checked', {
      sourceId: canonicalId,
      error: error instanceof Error ? error.message : 'unknown error',
    });
    return denied(canonicalId, use, fallback.policy, 'The source rights registry could not be checked. Use is denied until the latest approval/revocation status is available.');
  }

  if (!row) return fallback;
  const policy = toPolicy(row);
  if (row.status !== 'active') {
    return denied(canonicalId, use, policy, `The latest publisher/product licence record is ${row.status}; use is blocked until a new current version is reviewed.`);
  }
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    return denied(canonicalId, use, policy, 'The publisher/product rights review has expired; re-review is required before use.');
  }
  const reviewCurrent = row.rights_verified === true &&
    Boolean(row.reviewed_by) &&
    String(row.review_notes || '').trim().length >= 20 &&
    Boolean(row.publisher_permission_reference);
  if (!reviewCurrent) {
    return denied(canonicalId, use, policy, 'No current, complete, administrator-reviewed publisher rights record permits this use.');
  }
  if (!policy.allowed[use]) {
    return denied(canonicalId, use, policy, `The reviewed licence record does not permit ${use}.`);
  }
  if (use === 'local_farm_decision' && scale === 'farm' && policy.maximumDecisionScale !== 'farm') {
    return denied(canonicalId, use, policy, 'This source product is not validated at plot scale; a local field measurement or independent confirmation is required.');
  }

  return {
    sourceId: canonicalId,
    use,
    allowed: true,
    policy,
    reason: 'Permitted by the current administrator-reviewed publisher/product licence record.',
    attribution: policy.attribution,
  };
}

/** Return a registry row for admin display, without treating it as permission by itself. */
export async function listRegisteredSourcePolicies(): Promise<RegisteredPolicyRow[]> {
  const { rows } = await query<RegisteredPolicyRow>(
    `SELECT source_id, source_name, product_version, licence, licence_url, source_url,
            publisher_permission_reference, rights_verified, permitted_uses, attribution,
            restrictions, maximum_decision_scale, review_notes, reviewed_by, reviewed_at,
            expires_at, status
       FROM data_source_policies
      ORDER BY source_id ASC, reviewed_at DESC, created_at DESC, id DESC
      LIMIT 500`,
  );
  return rows;
}

/**
 * The newest recorded version of every source, picked as the features pick it (reviewed_at, then
 * created_at, then id), with how many versions it has. No limit: one row per source.
 */
export async function latestRegisteredSourcePolicies(): Promise<Array<RegisteredPolicyRow & { versions: number }>> {
  const { rows } = await query<RegisteredPolicyRow & { versions: string | number }>(
    `SELECT DISTINCT ON (source_id)
            source_id, source_name, product_version, licence, licence_url, source_url,
            publisher_permission_reference, rights_verified, permitted_uses, attribution,
            restrictions, maximum_decision_scale, review_notes, reviewed_by, reviewed_at,
            expires_at, status, COUNT(*) OVER (PARTITION BY source_id) AS versions
       FROM data_source_policies
      ORDER BY source_id ASC, reviewed_at DESC, created_at DESC, id DESC`,
  );
  return rows.map(row => ({ ...row, versions: Number(row.versions) }));
}
