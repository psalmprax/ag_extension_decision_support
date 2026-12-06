/**
 * Runs photo diagnosis over the labelled test set and records, per crop and label, how
 * many photos it got right. The run happens in the background (each photo is one AI
 * vision call, counted like any other), one run at a time.
 */
import { createHash } from 'crypto';
import { query, withTransaction } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { readStoredUpload } from '@/services/uploadService';
import { plantDiseaseService } from '@/services/plantDiseaseService';
import { matchesLabel, topPrediction } from './matching';
import { modelIdentity, wilsonLowerBound } from './gate';
import { TestSetError } from './testSet';

/** The most photos one run sends to the AI, to keep a run's cost bounded. */
export const MAX_PHOTOS_PER_RUN = Number(process.env.DIAGNOSIS_TEST_MAX_PHOTOS || 400);

interface TestPhoto { id: string; crop: string; label: string; storage_key: string; sha256: string }

async function photosToTest(): Promise<TestPhoto[]> {
    const { rows } = await query<TestPhoto>(
        `SELECT t.id, t.crop, t.label, u.storage_key, u.sha256
           FROM diagnosis_test_images t
           JOIN upload_records u ON u.id = t.upload_id
           JOIN diagnosis_dataset_assets a ON a.diagnosis_test_image_id = t.id
          WHERE u.status = 'active'
            AND a.review_status = 'approved'
            AND a.commercial_use_allowed = TRUE
            AND a.evaluation_allowed = TRUE
            AND a.consent_status IN ('granted', 'not_required')
            AND (a.source_type <> 'field_collected' OR EXISTS (
              SELECT 1 FROM data_consents c
               WHERE c.id::text = a.consent_reference AND c.status = 'granted'
                 AND c.purpose = 'agricultural_ai_dataset_use'
            ))
            AND a.split = 'test'
            AND EXISTS (SELECT 1 FROM diagnosis_dataset_annotations n
                         WHERE n.diagnosis_test_image_id = t.id AND n.disposition = 'accepted')
          ORDER BY t.created_at, t.id LIMIT $1`,
        [MAX_PHOTOS_PER_RUN],
    );
    return rows;
}

/** Test one photo; null when the photo could not be read (left out of the counts). */
export interface PhotoResult {
    predicted: string;
    confidence: number | null;
    correct: boolean;
    /** The model that answered ("provider/model"), or null when the answer does not say. */
    model: string | null;
}

export async function testPhoto(photo: TestPhoto): Promise<PhotoResult | null> {
    let buffer: Buffer;
    try {
        buffer = await readStoredUpload(photo.storage_key);
    } catch (error) {
        logger.warn(`Diagnosis test photo ${photo.id} could not be read:`, error);
        return null;
    }
    const analysis = await plantDiseaseService.analyzeImage(buffer, photo.crop);
    const top = topPrediction(analysis);
    return {
        predicted: top.name.slice(0, 200),
        confidence: top.confidence,
        correct: matchesLabel(top.name, photo.label),
        model: modelIdentity(analysis.provenance),
    };
}

/** Whether a measured model is a real one ("provider/model"), so its results can vouch for it. */
export const isNamedModel = (model: string | null): model is string => Boolean(model?.includes('/'));

/**
 * Replace the per-class results with this run's and record the model they were measured on, in one
 * transaction: the class results never point at a run whose model is not yet recorded.
 */
async function recordClassStatus(runId: string, runModelSummary: string | null): Promise<void> {
    await withTransaction(async client => {
        await client.query(
            `DELETE FROM diagnosis_class_status
              WHERE model IN (
                SELECT DISTINCT model FROM diagnosis_eval_results
                 WHERE run_id = $1 AND model IS NOT NULL AND model LIKE '%/%'
              )`,
            [runId],
        );
        await client.query(
            `INSERT INTO diagnosis_class_status (crop, label, samples, correct, run_id, model, independent_units)
             SELECT t.crop, t.label, COUNT(*)::int, COUNT(*) FILTER (WHERE r.correct)::int, $1, r.model,
                    COUNT(DISTINCT COALESCE(u.farmer_id::text, 'dataset:' || a.dataset_key))::int
               FROM diagnosis_eval_results r
               JOIN diagnosis_test_images t ON t.id = r.image_id
               JOIN diagnosis_dataset_assets a ON a.diagnosis_test_image_id = t.id
               JOIN upload_records u ON u.id = t.upload_id
              WHERE r.run_id = $1 AND r.model IS NOT NULL AND r.model LIKE '%/%'
              GROUP BY t.crop, t.label, r.model`,
            [runId],
        );
        await client.query(
            `UPDATE diagnosis_eval_runs SET status = 'finished', finished_at = NOW(), model = $2 WHERE id = $1`,
            [runId, runModelSummary],
        );
    });
}

/**
 * The model summary for a run. Class-level validation is recorded separately for each exact,
 * named provider/model that answered a photo; unnamed answers never receive a validation score.
 */
export function measuredModel(models: ReadonlyArray<string | null>): string | null {
    if (models.length === 0) return null;
    const answered = new Set(models);
    // Neither of these contains "/", so neither can ever equal a real model's identity.
    if (answered.has(null)) return 'unnamed model';
    if (answered.size > 1) return 'more than one model';
    return models[0];
}

export async function runEvaluation(runId: string, photos: TestPhoto[]): Promise<void> {
    const models: Array<string | null> = [];
    try {
        for (const photo of photos) {
            const result = await testPhoto(photo);
            if (result) {
                models.push(result.model);
                await query(
                    `INSERT INTO diagnosis_eval_results (run_id, image_id, predicted, confidence, correct, model)
                     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
                    [runId, photo.id, result.predicted, result.confidence, result.correct, result.model],
                );
            }
            await query(
                'UPDATE diagnosis_eval_runs SET done = done + 1, correct = correct + $2 WHERE id = $1',
                [runId, result?.correct ? 1 : 0],
            );
        }
        const model = measuredModel(models);
        await recordClassStatus(runId, model);
        if (!isNamedModel(model)) {
            logger.warn(`Diagnosis test run ${runId} used ${model ?? 'no identifiable model'}; no aggregate is attributed to a single provider/model.`);
        }
    } catch (error) {
        logger.error(`Diagnosis test run ${runId} failed:`, error);
        await query(`UPDATE diagnosis_eval_runs SET status = 'failed', finished_at = NOW() WHERE id = $1`, [runId]);
    }
}

/** Start a run in the background. Refused while another run is going or the set is empty. */
export async function startEvaluation(startedBy: string): Promise<{ id: string; total: number }> {
    const running = await query(
        `SELECT 1 FROM diagnosis_eval_runs WHERE status = 'running' AND started_at > NOW() - INTERVAL '6 hours' LIMIT 1`,
    );
    if (running.rows.length) throw new TestSetError('A test run is already going. Wait for it to finish.', 409);
    const photos = await photosToTest();
    if (photos.length === 0) throw new TestSetError('Add field photographs with approved commercial and evaluation rights, active consent or dataset licence, accepted expert labels, and the test split before running an evaluation.');
    const datasetVersion = createHash('sha256')
        .update(photos.map(photo => [photo.id, photo.sha256, photo.crop, photo.label].join('|')).sort().join('\n'))
        .digest('hex');
    const { rows } = await query<{ id: string }>(
        `INSERT INTO diagnosis_eval_runs (started_by, total, dataset_version) VALUES ($1, $2, $3) RETURNING id`,
        [startedBy, photos.length, datasetVersion],
    );
    const runId = rows[0].id;
    setImmediate(() => { void runEvaluation(runId, photos); });
    return { id: runId, total: photos.length };
}

export interface RunSummary {
    id: string; status: string; total: number; done: number; correct: number;
    model: string | null; datasetVersion: string | null;
    startedAt: string; finishedAt: string | null;
}

export async function latestRuns(limit = 5): Promise<RunSummary[]> {
    const { rows } = await query<{ id: string; status: string; total: number; done: number; correct: number; model: string | null; dataset_version: string | null; started_at: Date; finished_at: Date | null }>(
        `SELECT id, status, total, done, correct, model, dataset_version, started_at, finished_at FROM diagnosis_eval_runs ORDER BY started_at DESC LIMIT $1`,
        [limit],
    );
    return rows.map(row => ({
        id: row.id, status: row.status, total: row.total, done: row.done, correct: row.correct,
        model: row.model, datasetVersion: row.dataset_version,
        startedAt: new Date(row.started_at).toISOString(), finishedAt: row.finished_at ? new Date(row.finished_at).toISOString() : null,
    }));
}

/** The photos a run got wrong, to show the team where it fails. */
export async function runMistakes(runId: string, limit = 100) {
    const { rows } = await query<{ image_id: string; crop: string; label: string; predicted: string | null; storage_key: string }>(
        `SELECT r.image_id, t.crop, t.label, r.predicted, u.storage_key
           FROM diagnosis_eval_results r
           JOIN diagnosis_test_images t ON t.id = r.image_id
           JOIN upload_records u ON u.id = t.upload_id
          WHERE r.run_id = $1 AND NOT r.correct
          ORDER BY t.crop, t.label LIMIT $2`,
        [runId, limit],
    );
    return rows.map(row => ({
        imageId: row.image_id, crop: row.crop, label: row.label, predicted: row.predicted,
        url: `/api/v1/upload/file/${encodeURIComponent(row.storage_key)}`,
    }));
}


/** An anonymised per-class scorecard for reviewers and an independent evaluator. */
export async function runReport(runId: string) {
    const run = await query<{
        id: string; status: string; total: number; done: number; correct: number;
        model: string | null; dataset_version: string | null; started_at: Date; finished_at: Date | null;
    }>(
        `SELECT id, status, total, done, correct, model, dataset_version, started_at, finished_at
           FROM diagnosis_eval_runs WHERE id = $1`,
        [runId],
    );
    if (!run.rows[0]) return null;
    const classes = await query<{
        crop: string; label: string; model: string; samples: number; correct: number; independent_units: number;
    }>(
        `SELECT t.crop, t.label, r.model, COUNT(*)::int AS samples,
                COUNT(*) FILTER (WHERE r.correct)::int AS correct,
                COUNT(DISTINCT COALESCE(u.farmer_id::text, 'dataset:' || a.dataset_key))::int AS independent_units
           FROM diagnosis_eval_results r
           JOIN diagnosis_test_images t ON t.id = r.image_id
           JOIN diagnosis_dataset_assets a ON a.diagnosis_test_image_id = t.id
           JOIN upload_records u ON u.id = t.upload_id
          WHERE r.run_id = $1 AND r.model IS NOT NULL AND r.model LIKE '%/%'
          GROUP BY t.crop, t.label, r.model ORDER BY t.crop, t.label, r.model`,
        [runId],
    );
    const perClass = classes.rows.map(row => {
        const samples = Number(row.samples);
        const correct = Number(row.correct);
        const accuracy = samples > 0 ? correct / samples : null;
        return {
            crop: row.crop, label: row.label, model: row.model, samples, correct,
            independentUnits: Number(row.independent_units), accuracy,
            accuracyLower95: samples > 0 ? wilsonLowerBound(correct, samples) : null,
        };
    });
    return {
        ...run.rows[0],
        overallAccuracy: run.rows[0].done > 0 ? run.rows[0].correct / run.rows[0].done : null,
        perClass,
        interpretation: 'Held-out test-split report; not a field-impact study or a guarantee outside represented countries, crops, seasons, farms and devices.',
    };
}
