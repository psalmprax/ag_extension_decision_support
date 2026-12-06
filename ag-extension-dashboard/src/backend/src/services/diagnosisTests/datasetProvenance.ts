import { query, withTransaction } from '@/services/databaseService';
import type { ScopePrincipal } from '@/services/access/farmerScope';
import { normaliseLabel } from './matching';

export class DatasetProvenanceError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export interface DatasetProvenanceInput {
  datasetKey: string;
  sourceType: 'field_collected' | 'public_dataset' | 'partner_provided';
  licenseName: string;
  licenseUrl?: string | null;
  attributionText?: string | null;
  commercialUseAllowed: boolean;
  evaluationAllowed: boolean;
  modelTrainingAllowed: boolean;
  redistributionAllowed: boolean;
  consentStatus: 'granted' | 'not_required' | 'withdrawn' | 'unknown';
  consentReference?: string | null;
  country?: string | null;
  region?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  capturedAt?: string | null;
  growthStage?: string | null;
  deviceType?: string | null;
  split: 'train' | 'validation' | 'test' | 'unassigned';
}

export interface DatasetReviewInput {
  decision: 'approve' | 'reject';
  confirmedLabel?: string;
  method?: 'agronomist_reviewed' | 'lab_confirmed';
  reviewerQualification?: string;
  confidence?: number;
  evidenceReference?: string;
  reviewNote: string;
}

export async function submitDatasetProvenance(
  principal: ScopePrincipal,
  imageId: string,
  input: DatasetProvenanceInput,
): Promise<{ id: string; reviewStatus: string }> {
  const { rows } = await query<{
    id: string; label: string; labelled_by: string; farmer_id: string | null;
  }>(
    `SELECT t.id, t.label, t.labelled_by, u.farmer_id
       FROM diagnosis_test_images t JOIN upload_records u ON u.id = t.upload_id
      WHERE t.id = $1 AND u.status = 'active'`,
    [imageId],
  );
  const image = rows[0];
  if (!image) throw new DatasetProvenanceError('Labelled photo not found', 404);
  if (!['admin', 'regional_manager'].includes(principal.role) && image.labelled_by !== principal.userId) {
    throw new DatasetProvenanceError('Only the original labeller or a manager may submit dataset provenance', 403);
  }

  if (input.sourceType === 'field_collected') {
    if (!image.farmer_id || input.consentStatus !== 'granted' || !input.consentReference) {
      throw new DatasetProvenanceError('Field-collected photos require a farmer link and a consent record');
    }
    const consent = await query(
      `SELECT id FROM data_consents
        WHERE id = $1 AND farmer_id = $2 AND status = 'granted'
          AND purpose = 'agricultural_ai_dataset_use'`,
      [input.consentReference, image.farmer_id],
    );
    if (!consent.rows[0]) {
      throw new DatasetProvenanceError('No active agricultural_ai_dataset_use consent matches this photo');
    }
  } else if (input.sourceType === 'public_dataset') {
    if (input.consentStatus !== 'not_required' || !input.licenseUrl) {
      throw new DatasetProvenanceError('Public dataset records require a licence URL and consentStatus=not_required');
    }
  } else if (input.sourceType === 'partner_provided') {
    if (input.consentStatus !== 'granted' || !input.consentReference) {
      throw new DatasetProvenanceError('Partner-provided photos require a documented permission reference');
    }
  }
  if (input.consentStatus === 'withdrawn' || input.consentStatus === 'unknown') {
    throw new DatasetProvenanceError('Photos with withdrawn or unknown consent cannot enter a model dataset');
  }
  if (input.split === 'train' && !input.modelTrainingAllowed) {
    throw new DatasetProvenanceError('This licence does not permit model training');
  }
  if (input.split === 'test' && !input.evaluationAllowed) {
    throw new DatasetProvenanceError('This licence does not permit evaluation use');
  }

  const created = await query<{ id: string; review_status: string }>(
    `INSERT INTO diagnosis_dataset_assets
       (diagnosis_test_image_id, dataset_key, source_type, license_name, license_url, attribution_text,
        commercial_use_allowed, evaluation_allowed, model_training_allowed, redistribution_allowed,
        consent_status, consent_reference, country, region, latitude, longitude, captured_at,
        growth_stage, device_type, split, review_status, submitted_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::timestamp,$18,$19,$20,'pending',$21)
     ON CONFLICT (diagnosis_test_image_id) DO UPDATE SET
       dataset_key=EXCLUDED.dataset_key, source_type=EXCLUDED.source_type,
       license_name=EXCLUDED.license_name, license_url=EXCLUDED.license_url,
       attribution_text=EXCLUDED.attribution_text, commercial_use_allowed=EXCLUDED.commercial_use_allowed,
       evaluation_allowed=EXCLUDED.evaluation_allowed, model_training_allowed=EXCLUDED.model_training_allowed,
       redistribution_allowed=EXCLUDED.redistribution_allowed, consent_status=EXCLUDED.consent_status,
       consent_reference=EXCLUDED.consent_reference, country=EXCLUDED.country, region=EXCLUDED.region,
       latitude=EXCLUDED.latitude, longitude=EXCLUDED.longitude, captured_at=EXCLUDED.captured_at,
       growth_stage=EXCLUDED.growth_stage, device_type=EXCLUDED.device_type, split=EXCLUDED.split,
       review_status='pending', submitted_by=EXCLUDED.submitted_by, reviewed_by=NULL, reviewed_at=NULL,
       review_note=NULL, updated_at=NOW()
     WHERE diagnosis_dataset_assets.review_status <> 'approved'
     RETURNING id, review_status`,
    [
      imageId, input.datasetKey, input.sourceType, input.licenseName, input.licenseUrl ?? null,
      input.attributionText ?? null, input.commercialUseAllowed, input.evaluationAllowed,
      input.modelTrainingAllowed, input.redistributionAllowed, input.consentStatus,
      input.consentReference ?? null, input.country ?? null, input.region ?? null,
      input.latitude ?? null, input.longitude ?? null, input.capturedAt ?? null,
      input.growthStage ?? null, input.deviceType ?? null, input.split, principal.userId,
    ],
  );
  if (!created.rows[0]) {
    throw new DatasetProvenanceError('An approved asset cannot be silently edited; submit a new version instead', 409);
  }

  await query(
    `INSERT INTO diagnosis_dataset_annotations
       (diagnosis_test_image_id, label, method, reviewer_id, disposition, reviewer_qualification)
     VALUES ($1,$2,$3,$4,'candidate',$5)`,
    [
      imageId, image.label,
      principal.role === 'extension_officer' ? 'officer_confirmed' : 'agronomist_reviewed',
      principal.userId,
      principal.role === 'extension_officer'
        ? 'Extension officer field confirmation; requires independent expert review'
        : 'Submitted label awaiting independent adjudication',
    ],
  );
  return { id: created.rows[0].id, reviewStatus: created.rows[0].review_status };
}

export async function reviewDatasetProvenance(
  reviewer: ScopePrincipal,
  imageId: string,
  input: DatasetReviewInput,
): Promise<{ id: string; reviewStatus: string; confirmedLabel: string | null }> {
  if (!['admin', 'regional_manager'].includes(reviewer.role)) {
    throw new DatasetProvenanceError('Only a manager or administrator may approve dataset assets', 403);
  }
  return withTransaction(async client => {
    const { rows } = await client.query(
      `SELECT a.*, t.label AS submitted_label, t.labelled_by, u.farmer_id
         FROM diagnosis_dataset_assets a
         JOIN diagnosis_test_images t ON t.id = a.diagnosis_test_image_id
        WHERE t.id = $1 FOR UPDATE OF a`,
      [imageId],
    );
    const asset = rows[0];
    if (!asset) throw new DatasetProvenanceError('Dataset provenance not found', 404);
    if (asset.review_status === 'approved') {
      throw new DatasetProvenanceError('Dataset asset is already approved', 409);
    }
    if (asset.submitted_by === reviewer.userId || asset.labelled_by === reviewer.userId) {
      throw new DatasetProvenanceError('Four-eyes rule: the submitter or original labeller cannot approve this asset', 403);
    }
    if (input.decision === 'reject') {
      const updated = await client.query(
        `UPDATE diagnosis_dataset_assets
            SET review_status='rejected', reviewed_by=$2, review_note=$3, reviewed_at=NOW(), updated_at=NOW()
          WHERE diagnosis_test_image_id=$1 RETURNING id, review_status`,
        [imageId, reviewer.userId, input.reviewNote],
      );
      return { id: updated.rows[0].id, reviewStatus: updated.rows[0].review_status, confirmedLabel: null };
    }

    const label = normaliseLabel(input.confirmedLabel ?? '');
    if (!label || !input.method || !input.reviewerQualification?.trim() || !input.evidenceReference?.trim()) {
      throw new DatasetProvenanceError('Approval requires a confirmed label, review method, reviewer qualification and evidence reference');
    }
    if (!asset.commercial_use_allowed || !['granted', 'not_required'].includes(asset.consent_status)) {
      throw new DatasetProvenanceError('Commercial use and an adequate consent status are required');
    }
    if (asset.source_type === 'field_collected') {
      const currentConsent = await client.query(
        `SELECT id FROM data_consents
          WHERE id::text = $1 AND farmer_id = $2 AND status = 'granted'
            AND purpose = 'agricultural_ai_dataset_use'`,
        [asset.consent_reference, asset.farmer_id],
      );
      if (!currentConsent.rows[0]) {
        throw new DatasetProvenanceError('The farmer has not granted or has withdrawn agricultural AI dataset consent');
      }
    }
    if (!asset.evaluation_allowed && !asset.model_training_allowed) {
      throw new DatasetProvenanceError('The asset must be cleared for evaluation or model training');
    }
    if (asset.split === 'test' && !asset.evaluation_allowed) {
      throw new DatasetProvenanceError('The asset split is test but its licence does not permit evaluation');
    }
    if (asset.split === 'train' && !asset.model_training_allowed) {
      throw new DatasetProvenanceError('The asset split is train but its licence does not permit model training');
    }

    const updated = await client.query(
      `UPDATE diagnosis_dataset_assets
          SET review_status='approved', reviewed_by=$2, review_note=$3, reviewed_at=NOW(), updated_at=NOW()
        WHERE diagnosis_test_image_id=$1 RETURNING id, review_status`,
      [imageId, reviewer.userId, input.reviewNote],
    );
    await client.query('UPDATE diagnosis_test_images SET label=$2 WHERE id=$1', [imageId, label]);
    await client.query(
      `INSERT INTO diagnosis_dataset_annotations
         (diagnosis_test_image_id, label, method, reviewer_id, reviewer_qualification, confidence,
          disposition, evidence_reference)
       VALUES ($1,$2,$3,$4,$5,$6,'accepted',$7)`,
      [
        imageId, label, input.method, reviewer.userId, input.reviewerQualification.trim(),
        input.confidence ?? null, input.evidenceReference.trim(),
      ],
    );
    return { id: updated.rows[0].id, reviewStatus: updated.rows[0].review_status, confirmedLabel: label };
  });
}

export async function datasetReviewSummary() {
  const { rows } = await query(
    `SELECT a.review_status, a.split, a.source_type, a.country, t.crop,
            COUNT(*)::int AS photos,
            COUNT(*) FILTER (WHERE a.evaluation_allowed AND a.commercial_use_allowed)::int AS evaluation_permission,
            COUNT(*) FILTER (WHERE a.model_training_allowed AND a.commercial_use_allowed)::int AS training_permission
       FROM diagnosis_dataset_assets a
       JOIN diagnosis_test_images t ON t.id = a.diagnosis_test_image_id
      GROUP BY a.review_status, a.split, a.source_type, a.country, t.crop
      ORDER BY a.country, t.crop, a.review_status, a.split`,
  );
  return rows;
}

export async function approvedTrainingManifest() {
  const { rows } = await query(
    `SELECT t.id AS image_id, u.storage_key, u.sha256, t.crop, t.label, a.dataset_key,
            a.license_name, a.license_url, a.attribution_text, a.country, a.region,
            a.captured_at, a.growth_stage, a.device_type
       FROM diagnosis_dataset_assets a
       JOIN diagnosis_test_images t ON t.id = a.diagnosis_test_image_id
       JOIN upload_records u ON u.id = t.upload_id
      WHERE a.review_status='approved' AND a.commercial_use_allowed=TRUE
        AND a.model_training_allowed=TRUE AND a.consent_status IN ('granted','not_required')
        AND a.split='train'
        AND (a.source_type <> 'field_collected' OR EXISTS (
          SELECT 1 FROM data_consents c
           WHERE c.id::text = a.consent_reference AND c.status='granted'
             AND c.purpose='agricultural_ai_dataset_use'
        ))
        AND EXISTS (SELECT 1 FROM diagnosis_dataset_annotations n
                     WHERE n.diagnosis_test_image_id=t.id AND n.disposition='accepted')
      ORDER BY a.dataset_key, t.crop, t.label, t.id`,
  );
  return rows;
}
