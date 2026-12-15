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

export const MIN_SAMPLES = Number(process.env.DIAGNOSIS_MIN_SAMPLES || 50);
export const MIN_ACCURACY = Number(process.env.DIAGNOSIS_MIN_ACCURACY || 0.85);
export const MIN_DISTINCT_FARMS = Number(process.env.DIAGNOSIS_MIN_DISTINCT_FARMS || 5);
export const MIN_WILSON_LOWER_BOUND = Number(process.env.DIAGNOSIS_MIN_WILSON_LOWER_BOUND || 0.70);

export type ValidationStatus = 'tested' | 'below_threshold' | 'not_tested';

export interface DiagnosisValidation {
    status: ValidationStatus;
    samples: number;
    /** Share of test photos of this crop and problem the diagnosis got right (0–1); null when untested. */
    accuracy: number | null;
    /** Lower end of the two-sided 95% Wilson score interval for accuracy. */
    wilsonLowerBound: number | null;
    /** Conservative lower bound on farms represented across matching synonym classes. */
    distinctFarms: number;
}

interface ClassStatusRow { label: string; samples: number; correct: number; distinct_farmers: number; correct_farms?: number }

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
/**
 * Two-sided 95% Wilson lower confidence bound. A point accuracy from a tiny or highly
 * correlated photo set must not be presented as a reliable model score.
 */
export function wilsonLowerBound(correct: number, samples: number): number | null {
    if (!Number.isFinite(correct) || !Number.isFinite(samples) || samples <= 0 ||
        correct < 0 || correct > samples) return null;
    const z = 1.96;
    const n = samples;
    const p = correct / n;
    const denominator = 1 + (z * z) / n;
    const centre = p + (z * z) / (2 * n);
    const margin = z * Math.sqrt((p * (1 - p) / n) + (z * z) / (4 * n * n));
    return Math.max(0, (centre - margin) / denominator);
}

/**
 * The test result a diagnosis is judged on. Of the stored classes its name matches, only the most
 * specific count is used. Synonym classes may overlap in farmers, so their farm counts are not
 * added: the smallest reported count is used as a safe lower bound.
 */
export function validationFor(disease: string, classes: ClassStatusRow[]): DiagnosisValidation {
    const matching = classes.filter(c => typeof c.label === 'string' && matchesLabel(disease, c.label));
    const most = Math.max(0, ...matching.map(c => specificity(c.label)));
    const rows = matching.filter(c => specificity(c.label) === most);
    const samples = rows.reduce((total, c) => total + Number(c.samples || 0), 0);
    const correct = rows.reduce((total, c) => total + Number(c.correct || 0), 0);
    const distinctFarms = rows.length
        ? Math.min(...rows.map(c => Math.max(0, Number(c.distinct_farmers || 0))))
        : 0;
    if (samples === 0) {
        return { status: 'not_tested', samples: 0, accuracy: null, wilsonLowerBound: null, distinctFarms };
    }
    const accuracy = correct / samples;
    const photoBound = wilsonLowerBound(correct, samples);
    // Each farm is one cluster; every photo in a successful cluster must be
    // correct. Synonym classes may overlap, so use the worst class bound.
    const farmBounds = rows.map(row => wilsonLowerBound(Number(row.correct_farms), Number(row.distinct_farmers)));
    const clusterBound = farmBounds.length && farmBounds.every(bound => bound !== null)
        ? Math.min(...farmBounds.map(bound => bound ?? 0)) : null;
    const lowerBound = photoBound === null || clusterBound === null ? null : Math.min(photoBound,clusterBound);
    const passed = samples >= MIN_SAMPLES &&
        distinctFarms >= MIN_DISTINCT_FARMS &&
        accuracy >= MIN_ACCURACY &&
        lowerBound !== null &&
        lowerBound >= MIN_WILSON_LOWER_BOUND;
    return {
        status: passed ? 'tested' : 'below_threshold',
        samples,
        accuracy,
        wilsonLowerBound: lowerBound,
        distinctFarms,
    };
}

/** The analysis with each diagnosis's test result; untested ones need the officer's confirmation. */
export async function withValidation<T extends PlantImageAnalysis>(analysis: T, crop?: string | null): Promise<T & { validation: DiagnosisValidation | null }> {
    let classes: ClassStatusRow[] = [];
    const model = modelIdentity(analysis.provenance);
    if (crop?.trim() && model && !model.startsWith('unknown provider/')) {
        try {
            const { rows } = await query<ClassStatusRow>(
                `SELECT s.label,s.samples,s.correct,s.distinct_farmers,s.correct_farms
                   FROM diagnosis_governed_class_status s
                  WHERE s.crop=$1 AND s.model=$2 AND s.run_id=(
                      SELECT r.id FROM diagnosis_eval_runs r
                       WHERE r.model=$2 AND r.manifest_hash IS NOT NULL AND r.status='finished'
                       ORDER BY r.finished_at DESC,r.id DESC LIMIT 1)`,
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
