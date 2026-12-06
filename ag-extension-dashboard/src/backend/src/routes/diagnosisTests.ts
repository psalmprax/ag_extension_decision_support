/**
 * Testing photo diagnosis on labelled photos (services/diagnosisTests).
 *   GET    /diagnosis-tests             classes in the test set, their latest result, recent runs, thresholds
 *   POST   /diagnosis-tests/images      add a labelled photo (an upload id, crop, label)
 *   DELETE /diagnosis-tests/images/:id  remove one
 *   POST   /diagnosis-tests/runs        run diagnosis over the set (background)
 *   GET    /diagnosis-tests/runs/:id/mistakes   the photos a run got wrong
 */
import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authorize } from '@/middleware/authorize';
import { validate } from '@/middleware/validate';
import { safeError } from '@/utils/safeResponse';
import { logger } from '@/utils/logger';
import { addTestImage, listClasses, removeTestImage, TestSetError } from '@/services/diagnosisTests/testSet';
import { latestRuns, runMistakes, startEvaluation, MAX_PHOTOS_PER_RUN } from '@/services/diagnosisTests/evaluate';
import { MIN_ACCURACY, MIN_SAMPLES, MIN_INDEPENDENT_UNITS } from '@/services/diagnosisTests/gate';
import { submitDatasetProvenance, reviewDatasetProvenance, DatasetProvenanceError, datasetReviewSummary, approvedTrainingManifest } from '@/services/diagnosisTests/datasetProvenance';
import { runReport } from '@/services/diagnosisTests/evaluate';

const router = Router();
const reviewers = authorize(['admin', 'regional_manager']);

type Principal = { userId: string; role: string; isDemo?: boolean };
const principalOf = (req: Request) => req.user as Principal;

function fail(res: Response, error: unknown, what: string) {
    if (error instanceof DatasetProvenanceError) return res.status(error.status).json({ success: false, error: error.message });
    if (error instanceof TestSetError) return res.status(error.status).json({ success: false, error: error.message });
    logger.error(`Diagnosis tests: ${what} failed:`, error);
    return safeError(res, 500, `Could not ${what}`);
}

router.get('/', reviewers, async (_req: Request, res: Response) => {
    try {
        const [classes, runs, dataset] = await Promise.all([listClasses(), latestRuns(), datasetReviewSummary()]);
        return res.json({ success: true, data: { classes, runs, dataset, thresholds: { minSamples: MIN_SAMPLES, minIndependentUnits: MIN_INDEPENDENT_UNITS, minAccuracyLower95: MIN_ACCURACY, maxPhotosPerRun: MAX_PHOTOS_PER_RUN } } });
    } catch (error) { return fail(res, error, 'load the test set'); }
});

const imageSchema = z.object({
    uploadId: z.string().uuid(),
    crop: z.string().trim().min(2).max(80),
    label: z.string().trim().min(2).max(160),
    country: z.string().trim().max(100).optional(),
});

// Officers add photos they confirmed in the field; managers and admins add agronomist-labelled ones.
router.post('/images', authorize(['admin', 'regional_manager', 'extension_officer']), validate({ body: imageSchema }), async (req: Request, res: Response) => {
    try {
        return res.status(201).json({ success: true, data: await addTestImage(principalOf(req), req.body) });
    } catch (error) { return fail(res, error, 'add the photo'); }
});


const provenanceSchema = z.object({
    datasetKey: z.string().trim().min(2).max(120),
    sourceType: z.enum(['field_collected', 'public_dataset', 'partner_provided']),
    licenseName: z.string().trim().min(2).max(200),
    licenseUrl: z.string().url().max(2000).nullable().optional(),
    attributionText: z.string().trim().max(2000).nullable().optional(),
    commercialUseAllowed: z.boolean(),
    evaluationAllowed: z.boolean(),
    modelTrainingAllowed: z.boolean(),
    redistributionAllowed: z.boolean(),
    consentStatus: z.enum(['granted', 'not_required', 'withdrawn', 'unknown']),
    consentReference: z.string().trim().max(200).nullable().optional(),
    country: z.string().trim().max(100).nullable().optional(),
    region: z.string().trim().max(120).nullable().optional(),
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
    capturedAt: z.string().datetime().nullable().optional(),
    growthStage: z.string().trim().max(100).nullable().optional(),
    deviceType: z.string().trim().max(100).nullable().optional(),
    split: z.enum(['train', 'validation', 'test', 'unassigned']),
});

router.post('/images/:id/provenance', authorize(['admin', 'regional_manager', 'extension_officer']), validate({ body: provenanceSchema }), async (req: Request, res: Response) => {
    try {
        const data = await submitDatasetProvenance(principalOf(req), req.params.id, req.body);
        return res.status(202).json({ success: true, data });
    } catch (error) { return fail(res, error, 'submit dataset provenance'); }
});

const provenanceReviewSchema = z.object({
    decision: z.enum(['approve', 'reject']),
    confirmedLabel: z.string().trim().min(2).max(160).optional(),
    method: z.enum(['agronomist_reviewed', 'lab_confirmed']).optional(),
    reviewerQualification: z.string().trim().max(200).optional(),
    confidence: z.number().min(0).max(1).optional(),
    evidenceReference: z.string().trim().max(1000).optional(),
    reviewNote: z.string().trim().min(10).max(2000),
});

router.post('/images/:id/provenance/review', reviewers, validate({ body: provenanceReviewSchema }), async (req: Request, res: Response) => {
    try {
        const data = await reviewDatasetProvenance(principalOf(req), req.params.id, req.body);
        return res.json({ success: true, data });
    } catch (error) { return fail(res, error, 'review dataset provenance'); }
});

router.get('/datasets/summary', reviewers, async (_req: Request, res: Response) => {
    try {
        return res.json({ success: true, data: await datasetReviewSummary() });
    } catch (error) { return fail(res, error, 'load dataset summary'); }
});

router.get('/datasets/training-manifest', reviewers, async (_req: Request, res: Response) => {
    try {
        return res.json({
            success: true,
            data: {
                warning: 'Use only with training runs whose model card and commercial purpose match the stored dataset permissions.',
                assets: await approvedTrainingManifest(),
            },
        });
    } catch (error) { return fail(res, error, 'export approved training manifest'); }
});

router.get('/runs/:id/report', reviewers, async (req: Request, res: Response) => {
    try {
        const report = await runReport(req.params.id);
        return report
          ? res.json({ success: true, data: report })
          : res.status(404).json({ success: false, error: 'Evaluation run not found' });
    } catch (error) { return fail(res, error, 'build evaluation report'); }
});

router.delete('/images/:id', reviewers, async (req: Request, res: Response) => {
    try {
        const removed = await removeTestImage(req.params.id, principalOf(req));
        return removed ? res.json({ success: true }) : res.status(404).json({ success: false, error: 'Photo not found' });
    } catch (error) { return fail(res, error, 'remove the photo'); }
});

router.post('/runs', reviewers, async (req: Request, res: Response) => {
    try {
        return res.status(202).json({ success: true, data: await startEvaluation(principalOf(req).userId) });
    } catch (error) { return fail(res, error, 'start the test'); }
});

router.get('/runs/:id/mistakes', reviewers, async (req: Request, res: Response) => {
    try {
        return res.json({ success: true, data: await runMistakes(req.params.id) });
    } catch (error) { return fail(res, error, 'load the mistakes'); }
});

export default router;
