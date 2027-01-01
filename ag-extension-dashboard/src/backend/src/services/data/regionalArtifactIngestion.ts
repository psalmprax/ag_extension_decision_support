import { createHash } from 'crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { query, withTransaction } from '@/services/databaseService';

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const d = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value && d.getTime() <= Date.now();
}, 'Give a real historical observation date');
const gridCoordinate = (min: number, max: number) => z.number().finite().min(min).max(max)
  .refine(value => Number.isInteger(value * 4), 'Use a public regional grid at 0.25 degree intervals');
const shared = {
  productVersion: z.string().trim().min(1).max(120),
  sourceReference: z.string().url().max(2048),
  upstreamArtifactHash: z.string().regex(/^[a-f0-9]{64}$/),
  gridLatitude: gridCoordinate(-90, 90),
  gridLongitude: gridCoordinate(-180, 180),
};

const daily = z.object({
  observedOn: dateOnly,
  temperatureC: z.number().finite().min(-100).max(80).optional(),
  precipitationMm: z.number().finite().min(0).max(2000).optional(),
  relativeHumidityPct: z.number().finite().min(0).max(100).optional(),
  solarRadiationMjPerM2: z.number().finite().min(0).max(100).optional(),
}).strict().refine(row => Object.keys(row).length > 1, 'At least one modelled measurement is required');

const soil = z.object({
  depth: z.literal('0-5cm'),
  ph: z.number().finite().min(0).max(14).optional(),
  organicCarbonGPerKg: z.number().finite().min(0).max(1000).optional(),
  nitrogenMgPerKg: z.number().finite().min(0).max(1000000).optional(),
  sandPct: z.number().finite().min(0).max(100).optional(),
  siltPct: z.number().finite().min(0).max(100).optional(),
  clayPct: z.number().finite().min(0).max(100).optional(),
}).strict().refine(row => Object.keys(row).length > 1, 'At least one modelled soil property is required')
  .refine(row => {
    // All three fractions describe one composition. Allow small model/rounding
    // discrepancies, but never silently normalize a physically inconsistent record.
    if (row.sandPct === undefined || row.siltPct === undefined || row.clayPct === undefined) return true;
    return Math.abs(row.sandPct + row.siltPct + row.clayPct - 100) <= 5;
  }, 'Complete soil texture fractions must total 100% within five percentage points');

const sourceHosts: Record<string, readonly string[]> = {
  'nasa-power': ['power.larc.nasa.gov'],
  soilgrids: ['isric.org', 'www.isric.org', 'rest.isric.org', 'data.isric.org'],
};

export const regionalArtifactSchema = z.discriminatedUnion('sourceId', [
  z.object({ ...shared, sourceId: z.literal('nasa-power'), observations: z.array(daily).min(1).max(366) }).strict(),
  z.object({ ...shared, sourceId: z.literal('soilgrids'), observations: z.array(soil).length(1) }).strict(),
]).superRefine((value, ctx) => {
  let validReference = false;
  try {
    const url = new URL(value.sourceReference);
    validReference = url.protocol === 'https:' && !url.username && !url.password &&
      !url.search && !url.hash && !url.port && sourceHosts[value.sourceId].includes(url.hostname);
  } catch { /* fail closed */ }
  if (!validReference) ctx.addIssue({ code: 'custom', path: ['sourceReference'], message: 'Use an official public source HTTPS reference without credentials, query or fragment' });
  if (value.sourceId === 'nasa-power' && new Set(value.observations.map(row => row.observedOn)).size !== value.observations.length) {
    ctx.addIssue({ code: 'custom', path: ['observations'], message: 'Observation dates must be unique within the submitted artifact' });
  }
});
type RegionalArtifact = z.infer<typeof regionalArtifactSchema>;

export class ArtifactIngestionError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

function digest(value: unknown): string {
  const canonical = JSON.stringify(value, (_key: string, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0))
      : item);
  return createHash('sha256').update(canonical).digest('hex');
}

interface Policy {
  id: string; source_id: string; product_version: string; status: string;
  rights_verified: boolean; unexpired: boolean; reviewer_authorized: boolean; permitted_uses: unknown;
  licence: string; licence_url: string; source_url: string; attribution: string;
  restrictions: unknown; publisher_permission_reference: string; reviewed_at: Date;
  maximum_decision_scale: string;
}
interface Run { id: string; records_received: number; records_stored: number }
export interface ArtifactRunResult { runId: string; recordsReceived: number; recordsStored: number; replayed: boolean }

async function lockCurrentPolicy(client: PoolClient, principalId: string, artifact: Pick<RegionalArtifact,'sourceId'|'productVersion'>): Promise<Policy> {
  const account = await client.query(
    `SELECT id FROM users WHERE id=$1 AND role='admin' AND is_system_admin IS TRUE
      AND is_active IS TRUE AND is_demo IS NOT TRUE FOR SHARE`, [principalId]);
  if (account.rowCount !== 1) throw new ArtifactIngestionError('System administrator privileges required', 403);
  // Same lock as rights review/revocation. No concurrent policy replacement
  // can slip between the authorization decision and storage commit.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [artifact.sourceId]);
  const { rows } = await client.query<Policy>(
    `SELECT id,source_id,product_version,status,rights_verified,
            (expires_at IS NULL OR expires_at > clock_timestamp()) AS unexpired,
            EXISTS (SELECT 1 FROM users reviewer WHERE reviewer.id=p.reviewed_by
              AND reviewer.role='admin' AND reviewer.is_system_admin IS TRUE
              AND reviewer.is_active IS TRUE AND reviewer.is_demo IS NOT TRUE) AS reviewer_authorized,
            permitted_uses,licence,licence_url,source_url,attribution,restrictions,
            publisher_permission_reference,reviewed_at,maximum_decision_scale
       FROM data_source_policies p WHERE source_id=$1
      ORDER BY reviewed_at DESC, created_at DESC, id DESC LIMIT 1 FOR SHARE`, [artifact.sourceId]);
  const p = rows[0];
  const uses = new Set(Array.isArray(p?.permitted_uses) ? p.permitted_uses : []);
  if (!p || p.product_version !== artifact.productVersion || p.status !== 'active' ||
      p.rights_verified !== true || p.unexpired !== true || p.reviewer_authorized !== true || !p.publisher_permission_reference ||
      !uses.has('commercial_service') || !uses.has('persistent_storage')) {
    throw new ArtifactIngestionError('No current exact-product policy permits commercial ingestion and persistent storage', 409);
  }
  return p;
}

function recordRows(artifact: RegionalArtifact, policyId: string) {
  const kind = artifact.sourceId === 'nasa-power' ? 'daily_agroclimate' : 'soil_regional_baseline';
  const observations = artifact.sourceId === 'nasa-power'
    ? artifact.observations.toSorted((a,b) => a.observedOn.localeCompare(b.observedOn))
    : artifact.observations;
  return observations.map(payload => {
    const observed_on = 'observedOn' in payload ? payload.observedOn : null;
    const record_key = digest({ policyId, sourceVersion: artifact.productVersion, kind,
      latitude: artifact.gridLatitude, longitude: artifact.gridLongitude, observed_on, payload });
    return { record_key, observed_on, payload };
  });
}
function result(row: Run, replayed: boolean): ArtifactRunResult {
  return { runId: row.id, recordsReceived: row.records_received, recordsStored: row.records_stored, replayed };
}

/**
 * Persist only bounded, public, operator-submitted regional artifacts.
 * The upstream hash/reference and declared version are evidence claims, not
 * independent provider attestation. No automatic advisory grounding or training.
 */
export interface ProviderRetrievalEvidence {
  policyId: string;
  requestMetadata: Record<string, string | number>;
  retrievedAt: string;
}

export async function preflightRegionalRetrieval(principalId: string, sourceId: RegionalArtifact['sourceId'], productVersion: string): Promise<string> {
  return withTransaction(async client => (await lockCurrentPolicy(client, principalId, {sourceId,productVersion})).id);
}

// The HTTP operator-submission route cannot supply the internal retrieval evidence.
export async function ingestRegionalArtifact(principalId: string, input: unknown, retrieval?: ProviderRetrievalEvidence): Promise<ArtifactRunResult> {
  const artifact = regionalArtifactSchema.parse(input);
  return withTransaction(async client => {
    const policy = await lockCurrentPolicy(client, principalId, artifact);
    if (retrieval && retrieval.policyId !== policy.id) {
      throw new ArtifactIngestionError('Source review changed during retrieval; nothing was persisted',409);
    }
    const rows = recordRows(artifact, policy.id);
    const origin = retrieval ? 'provider_retrieved_version_declared' : 'operator_submitted_not_provider_verified';
    const submission = digest({ ...artifact, origin, request:retrieval?.requestMetadata ?? null, observations: rows.map(row => row.payload) });
    const inserted = await client.query<Run>(
      `INSERT INTO data_ingestion_runs(policy_id,requested_by,submission_hash,upstream_artifact_hash,source_reference,records_received,
          retrieval_kind,request_metadata,retrieved_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) ON CONFLICT(policy_id,submission_hash) DO NOTHING
       RETURNING id,records_received,records_stored`,
      [policy.id, principalId, submission, artifact.upstreamArtifactHash, artifact.sourceReference, rows.length,
       origin,JSON.stringify(retrieval?.requestMetadata ?? {}),retrieval?.retrievedAt ?? null]);
    if (!inserted.rows[0]) {
      const existing = await client.query<Run>(
        'SELECT id,records_received,records_stored FROM data_ingestion_runs WHERE policy_id=$1 AND submission_hash=$2',
        [policy.id, submission]);
      if (!existing.rows[0]) throw new Error('Artifact replay identity unavailable');
      return result(existing.rows[0], true);
    }
    const run = inserted.rows[0];
    const snapshot = { policyId: policy.id, sourceId: policy.source_id, productVersion: policy.product_version,
      licence: policy.licence, licenceUrl: policy.licence_url, sourceUrl: policy.source_url,
      attribution: policy.attribution, restrictions: policy.restrictions, permittedUses: policy.permitted_uses,
      permissionReference: policy.publisher_permission_reference, reviewedAt: policy.reviewed_at,
      maximumDecisionScale: policy.maximum_decision_scale, provenance: origin,
      groundingAllowed: false, trainingAllowed: false };
    const stored = await client.query(
      `INSERT INTO agricultural_data_records(record_key,policy_id,ingestion_run_id,source_version,data_kind,
             grid_latitude,grid_longitude,observed_on,payload,license_snapshot)
       SELECT r.record_key,$1,$2,$3,$4,$5,$6,r.observed_on,r.payload,$7::jsonb
         FROM jsonb_to_recordset($8::jsonb) AS r(record_key text, observed_on date, payload jsonb)
       ON CONFLICT(record_key) DO NOTHING`,
      [policy.id, run.id, policy.product_version, artifact.sourceId === 'nasa-power' ? 'daily_agroclimate' : 'soil_regional_baseline',
       artifact.gridLatitude, artifact.gridLongitude, JSON.stringify(snapshot), JSON.stringify(rows)]);
    // Do not commit across the review expiry boundary.
    const current = await client.query(
      "SELECT id FROM data_source_policies WHERE id=$1 AND status='active' AND (expires_at IS NULL OR expires_at > clock_timestamp())",
      [policy.id]);
    if (current.rowCount !== 1) throw new ArtifactIngestionError('Source rights expired before ingestion completed', 409);
    const completed = await client.query<Run>(
      'UPDATE data_ingestion_runs SET records_stored=$2 WHERE id=$1 RETURNING id,records_received,records_stored',
      [run.id, stored.rowCount ?? 0]);
    if (!completed.rows[0]) throw new Error('Artifact ingestion run unavailable');
    return result(completed.rows[0], false);
  });
}

export async function listRegionalArtifactRuns() {
  const { rows } = await query(
    `SELECT r.id,p.source_id,p.product_version,p.status AS current_policy_status,
            r.records_received,r.records_stored,r.retrieval_kind,r.retrieved_at,r.created_at
       FROM data_ingestion_runs r JOIN data_source_policies p ON p.id=r.policy_id
      ORDER BY r.created_at DESC,r.id LIMIT 50`);
  return rows;
}
