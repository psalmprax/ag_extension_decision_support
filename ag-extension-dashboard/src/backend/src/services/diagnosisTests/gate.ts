/**
 * What a farmer is told about a photo diagnosis depends on how it did on labelled photos
 * of that crop and problem. A diagnosis is "tested" only when the latest run, made with the
 * same model that gave this diagnosis, had enough photos of that class and got enough of them
 * right; otherwise it is marked for the officer to confirm, however sure the AI says it is.
 * A result earned by one model never vouches for another.
 */
import { createHash } from 'crypto';
import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import type { DiagnosticProvenance, PlantImageAnalysis } from '@/services/plantDiseaseService';
import { labelWords, matchesLabel, normaliseLabel } from './matching';

export const MIN_SAMPLES = Number(process.env.DIAGNOSIS_MIN_SAMPLES || 300);
export const MIN_INDEPENDENT_UNITS = Number(process.env.DIAGNOSIS_MIN_INDEPENDENT_UNITS || 30);
export const MIN_ACCURACY = Number(process.env.DIAGNOSIS_MIN_ACCURACY || 0.85);

export type ValidationStatus = 'tested' | 'below_threshold' | 'not_tested';

/** Wilson score interval lower bound; a point estimate alone overstates small-sample certainty. */
export function wilsonLowerBound(correct: number, samples: number, z = 1.96): number {
    if (!Number.isInteger(samples) || samples <= 0 || !Number.isFinite(correct) || correct < 0 || correct > samples) return 0;
    const p = correct / samples;
    const z2 = z * z;
    const denominator = 1 + z2 / samples;
    const centre = p + z2 / (2 * samples);
    const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * samples)) / samples);
    return Math.max(0, (centre - margin) / denominator);
}

export interface DiagnosisValidation {
    status: ValidationStatus;
    samples: number;
    /** Share of test photos of this crop and problem the diagnosis got right (0–1); null when untested. */
    accuracy: number | null;
    accuracyLower95: number | null;
    independentUnits: number;
}

interface ClassStatusRow { label: string; samples: number; correct: number; independent_units?: number }

/** diagnosis_eval_runs.model is varchar(200). */
const MODEL_COLUMN_LENGTH = 200;

/**
 * Which model gave an analysis, as test runs record it ("provider/model"), or null when the
 * analysis does not say: an unknown model has no test results to be judged on.
 */
export function modelIdentity(provenance: Pick<DiagnosticProvenance, 'provider' | 'model'> | null | undefined): string | null {
    const model = provenance?.model?.trim();
    if (!model) return null;
    const identity = `${provenance?.provider?.trim() || 'unknown provider'}/${model}`;
    if (identity.length <= MODEL_COLUMN_LENGTH) return identity;
    // Too long for the column: a digest of the whole name, never a cut-off one, keeps two models
    // whose names differ only near the end apart. It contains "/", so it still counts as named.
    return `long model name/sha256:${createHash('sha256').update(identity).digest('hex')}`;
}

/** How specifically a label names a problem: its distinct words, with same-problem names made one. */
function specificity(label: string): number {
    return new Set(labelWords(label)).size;
}

/**
 * The test result a diagnosis is judged on. Of the stored classes its name matches, only the most
 * specific count ("Leaf Rust" is judged on "leaf rust" photos, not on a looser "rust" class), and
 * those are added up ("stripe rust" and "yellow rust" are one problem). Row order does not matter.
 */
export function validationFor(disease: string, classes: ClassStatusRow[]): DiagnosisValidation {
    const matching = classes.filter(c => typeof c.label === 'string' && matchesLabel(disease, c.label));
    const most = Math.max(0, ...matching.map(c => specificity(c.label)));
    const rows = matching.filter(c => specificity(c.label) === most);
    // Counts can arrive as strings (Postgres bigint), so they are added as numbers.
    const samples = rows.reduce((total, c) => total + Number(c.samples || 0), 0);
    const correct = rows.reduce((total, c) => total + Number(c.correct || 0), 0);
    if (samples === 0) return { status: 'not_tested', samples: 0, accuracy: null, accuracyLower95: null, independentUnits: 0 };
    const accuracy = correct / samples;
    const independentUnits = rows.reduce((maximum, row) => Math.max(maximum, Number(row.independent_units || 0)), 0);
    const accuracyLower95 = wilsonLowerBound(correct, samples);
    const passed = samples >= MIN_SAMPLES && independentUnits >= MIN_INDEPENDENT_UNITS
      && accuracyLower95 >= MIN_ACCURACY;
    return { status: passed ? 'tested' : 'below_threshold', samples, accuracy, accuracyLower95, independentUnits };
}

/** The analysis with each diagnosis's test result; untested ones need the officer's confirmation. */
export async function withValidation<T extends PlantImageAnalysis>(analysis: T, crop?: string | null): Promise<T & { validation: DiagnosisValidation | null }> {
    let classes: ClassStatusRow[] = [];
    const model = modelIdentity(analysis.provenance);
    if (crop?.trim() && model) {
        try {
            const { rows } = await query<ClassStatusRow>(
                `WITH latest_run AS (
                    SELECT r.run_id AS id
                      FROM diagnosis_eval_results r
                      JOIN diagnosis_eval_runs e ON e.id = r.run_id
                     WHERE e.status = 'finished' AND r.model = $2
                     ORDER BY e.finished_at DESC NULLS LAST, e.started_at DESC
                     LIMIT 1
                  )
                  SELECT t.label,
                         COUNT(*)::int AS samples,
                         COUNT(*) FILTER (WHERE r.correct)::int AS correct,
                         COUNT(DISTINCT COALESCE(u.farmer_id::text, 'dataset:' || a.dataset_key))::int AS independent_units
                    FROM latest_run lr
                    JOIN diagnosis_eval_results r ON r.run_id = lr.id AND r.model = $2
                    JOIN diagnosis_test_images t ON t.id = r.image_id
                    JOIN diagnosis_dataset_assets a ON a.diagnosis_test_image_id = t.id
                    JOIN upload_records u ON u.id = t.upload_id
                   WHERE t.crop = $1
                     AND a.review_status = 'approved'
                     AND a.commercial_use_allowed = TRUE
                     AND a.evaluation_allowed = TRUE
                     AND a.consent_status IN ('granted', 'not_required')
                     AND (a.source_type <> 'field_collected' OR EXISTS (
                       SELECT 1 FROM data_consents c
                        WHERE c.id::text = a.consent_reference
                          AND c.status = 'granted'
                          AND c.purpose = 'agricultural_ai_dataset_use'
                     ))
                     AND a.split = 'test'
                     AND EXISTS (SELECT 1 FROM diagnosis_dataset_annotations n
                                  WHERE n.diagnosis_test_image_id = t.id AND n.disposition = 'accepted')
                   GROUP BY t.label`,
                [normaliseLabel(crop), model],
            );
            classes = rows;
        } catch (error) {
            logger.warn('Diagnosis test results unavailable; treating every diagnosis as untested:', error);
        }
    }
    const diseases = (analysis.diseases ?? []).map(d => {
        const validation = validationFor(d.disease, classes);
        return { ...d, validation, reviewStatus: validation.status === 'tested' ? d.reviewStatus : 'needs_expert_review' as const };
    });
    const top = diseases.toSorted((a, b) => b.confidence - a.confidence)[0];
    return {
        ...analysis,
        diseases,
        reviewStatus: top && top.validation.status !== 'tested' ? 'needs_expert_review' : analysis.reviewStatus,
        validation: top?.validation ?? null,
    };
}
