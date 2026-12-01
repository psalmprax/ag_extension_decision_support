import { Router, Request, Response } from 'express';
import { authorize, optionalAuth, AuthRequest } from '@/middleware/authorize';
import { checkUsageLimit } from '@/middleware/usageMiddleware';
import { ANALYSIS_UNAVAILABLE, plantDiseaseService, type DiseaseDiagnosis, type PlantImageAnalysis } from '@/services/plantDiseaseService';
import { MAX_UPLOAD_BYTES } from '@/services/uploadService';
import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { safeError } from '@/utils/safeResponse';
import { logSensitiveAction } from '@/middleware/auditMiddleware';
import { outbreakService } from '@/services/outbreakService';
import { agronomicSafetyGuard } from '@/services/security/agronomicSafetyGuard';
import { withValidation } from '@/services/diagnosisTests/gate';
import { requestCanSeeFarmer } from '@/services/access/farmerScope';

const router = Router();

// Apply authorization for inference routes
const allowedRoles = authorize(['extension_officer', 'admin', 'farmer']);

// Get all available diseases (public reference library)
router.get('/', optionalAuth, async (_req: Request, res: Response) => {
    try {
        const diseases = plantDiseaseService.getAllDiseases();
        res.json({ success: true, data: diseases });
    } catch (error) {
        logger.error('Failed to get diseases:', error);
        safeError(res, 500, 'Failed to get diseases');
    }
});

interface DiagnosisHistoryRow {
    id: string;
    farmer_id: string | null;
    district: string | null;
    crop: string;
    disease_label: string;
    confidence: string | number | null;
    source: string;
    created_at: Date | string;
    has_result: boolean | null;
}

interface SavedResultRow {
    id: string;
    user_id: string | null;
    created_at: Date | string;
    content: unknown;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SEARCH_LENGTH = 100;

/** A search box entry as an ILIKE pattern, taken literally: %, _ and \\ match themselves. */
function historySearchPattern(raw: unknown): string | null {
    const text = typeof raw === 'string' ? raw.trim().slice(0, MAX_SEARCH_LENGTH) : '';
    return text ? `%${text.replace(/[\\%_]/g, '\\$&')}%` : null;
}

/**
 * GET /history — the caller's own diagnosis history.
 *
 * `diagnosis_events` previously fed outbreak clusters only: nobody could read
 * back what they had concluded. The rows now record the account that performed
 * the diagnosis, so an officer or farmer can review their own history.
 * Administrators may pass `userId` to audit another account; every other role
 * sees only its own rows, whatever it asks for.
 */
router.get('/history', authorize(['admin', 'regional_manager', 'extension_officer', 'farmer']), async (req: AuthRequest, res: Response) => {
    try {
        const requestedUserId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
        if (requestedUserId && req.user?.role !== 'admin') {
            return res.status(403).json({
                success: false,
                error: 'Only administrators can read another user\'s diagnosis history',
            });
        }
        const targetUserId = requestedUserId || req.user?.userId;
        if (!targetUserId) {
            return res.status(401).json({ success: false, error: 'Unauthorized' });
        }

        const parsedLimit = parseInt(String(req.query.limit ?? '25'), 10);
        const limit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(1, parsedLimit)) : 25;
        const parsedOffset = parseInt(String(req.query.offset ?? '0'), 10);
        const offset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;

        // Search matches the problem, crop or district the entry was recorded with.
        const pattern = historySearchPattern(req.query.q);
        const { rows } = await query<DiagnosisHistoryRow>(
            `SELECT id, farmer_id, district, crop, disease_label, confidence, source, created_at,
                    report_id IS NOT NULL AS has_result
               FROM diagnosis_events
              WHERE user_id = $1${pattern ? ' AND (disease_label ILIKE $4 OR crop ILIKE $4 OR district ILIKE $4)' : ''}
              ORDER BY created_at DESC
              LIMIT $2 OFFSET $3`,
            pattern ? [targetUserId, limit, offset, pattern] : [targetUserId, limit, offset]
        );

        res.json({
            success: true,
            data: {
                items: rows.map(row => ({
                    id: row.id,
                    farmerId: row.farmer_id,
                    district: row.district,
                    crop: row.crop,
                    diseaseLabel: row.disease_label,
                    confidence: row.confidence === null ? null : Number(row.confidence),
                    source: row.source,
                    createdAt: row.created_at,
                    hasResult: row.has_result === true,
                })),
                limit,
                offset,
            },
        });
    } catch (error) {
        logger.error('Failed to read diagnosis history:', error);
        safeError(res, 500, 'Failed to read diagnosis history');
    }
});

/**
 * GET /history/:id/result — the full photo-check result saved with a history entry, for the
 * account that made the check (or an administrator). Anyone else, an entry without a saved
 * result, and an id that is not one all get "not found", so nothing reveals that an entry exists.
 */
router.get('/history/:id/result', authorize(['admin', 'regional_manager', 'extension_officer', 'farmer']), async (req: AuthRequest, res: Response) => {
    const notFound = () => res.status(404).json({ success: false, error: 'No saved result for this entry' });
    try {
        const { id } = req.params;
        if (!UUID_PATTERN.test(id)) return notFound();
        const { rows } = await query<SavedResultRow>(
            `SELECT e.id, e.user_id, e.created_at, r.content
               FROM diagnosis_events e
               JOIN reports r ON r.id = e.report_id
              WHERE e.id = $1 AND r.type = 'disease_diagnosis'`,
            [id]
        );
        const row = rows[0];
        if (!row || (row.user_id !== req.user?.userId && req.user?.role !== 'admin')) return notFound();

        const content = typeof row.content === 'string' ? JSON.parse(row.content) as unknown : row.content;
        if (!content || typeof content !== 'object') return notFound();
        const { metadata, ...analysis } = content as Record<string, unknown> & { metadata?: { cropType?: unknown } };
        const cropType = typeof metadata?.cropType === 'string' && metadata.cropType.trim() ? metadata.cropType : null;
        return res.json({ success: true, data: { id: row.id, createdAt: row.created_at, cropType, analysis } });
    } catch (error) {
        logger.error('Failed to read saved diagnosis result:', error);
        return safeError(res, 500, 'Failed to read the saved result');
    }
});

// Get specific disease information (public reference library)
router.get('/:diseaseName', optionalAuth, async (req: Request, res: Response) => {
    try {
        const { diseaseName } = req.params;
        const diseaseInfo = plantDiseaseService.getDiseaseInfo(diseaseName);

        if (!diseaseInfo) {
            return res.status(404).json({ success: false, error: 'Disease not found' });
        }

        res.json({ success: true, data: diseaseInfo });
    } catch (error) {
        logger.error('Failed to get disease info:', error);
        safeError(res, 500, 'Failed to get disease info');
    }
});

function rejectUnsafeRecommendation(req: AuthRequest, res: Response): boolean {
    const { cropType } = req.body;
    // Regulatory Safety Gating (AD-001 / CE-001)
    if (req.body.jurisdiction && (req.body.pesticideName || req.body.pesticideMlHa)) {
        const boundaryCheck = agronomicSafetyGuard.validateStructuredMetrics({
            cropType: typeof cropType === 'string' ? cropType : undefined,
            jurisdiction: req.body.jurisdiction,
            pesticideName: req.body.pesticideName,
            pesticideMlHa: typeof req.body.pesticideMlHa === 'number' ? req.body.pesticideMlHa : undefined,
            daysToHarvest: typeof req.body.daysToHarvest === 'number' ? req.body.daysToHarvest : undefined,
            floweringOrPollinatorsPresent: Boolean(req.body.floweringPresent || req.body.pollinatorsPresent),
            adviceTimestamp: req.body.adviceTimestamp,
            farmerId: req.body.farmerId,
            clientOfflineContext: req.body.clientOfflineContext,
        });

        if (boundaryCheck.regulatoryDecision?.status === 'HARD_REJECTION') {
            res.status(422).json({
                success: false,
                error: boundaryCheck.regulatoryDecision.rejectionMessage || 'Chemical recommendation rejected under fail-closed regulatory governance',
                regulatoryDecision: boundaryCheck.regulatoryDecision,
            });
            return true;
        }
    }

    return false;
}

/**
 * The farmer record a check is about: a farmer's own record (their account is not their farmer
 * id), or the farmer an officer names when they may see that farmer; otherwise none.
 */
async function diagnosisFarmerId(req: AuthRequest): Promise<string | null> {
    if (req.user?.role === 'farmer') {
        const { rows } = await query<{ id: string }>('SELECT id FROM farmers WHERE user_id = $1 LIMIT 1', [req.user.userId]);
        return rows[0]?.id ?? null;
    }
    const named = typeof req.body.farmerId === 'string' ? req.body.farmerId : null;
    return named && (await requestCanSeeFarmer(req, named)) ? named : null;
}

/**
 * Every check goes into the person's history, whatever the confidence; the outbreak counts
 * read only the surer ones (OUTBREAK_MIN_CONFIDENCE in the outbreak service).
 */
function recordDiagnosisEvents(
    req: AuthRequest,
    items: Array<{ disease: string; confidence: unknown }>,
    crop: string,
    source: 'symptom_diagnosis' | 'ai_vision' | 'video_call',
    reportId: string | null = null,
): void {
    void (async () => {
        const farmerId = await diagnosisFarmerId(req);
        const district = typeof req.body.district === 'string' && req.body.district ? req.body.district : null;
        for (const item of items) {
            const confidence = parseDiagnosisConfidence(item.confidence);
            if (confidence === null || !item.disease) continue;
            await outbreakService.recordDiagnosisEvent({
                farmerId,
                userId: req.user?.userId ?? null,
                district,
                crop,
                diseaseLabel: item.disease,
                confidence,
                source,
                reportId,
            });
        }
    })().catch(err => logger.error(`[outbreak] failed to record ${source} event:`, err));
}

function recordSymptomOutbreakEvents(req: AuthRequest, diagnosis: DiseaseDiagnosis[]): void {
    const { cropType } = req.body;
    recordDiagnosisEvents(req, diagnosis, typeof cropType === 'string' && cropType ? cropType : 'unspecified', 'symptom_diagnosis');
}

function validatePlantImage(imageData: string, res: Response): boolean {
    // Validate file size (max 10MB decoded) before heap allocation
    const base64Data = imageData.split(',')[1] || imageData;
    if (base64Data.length > Math.ceil(MAX_UPLOAD_BYTES * 4 / 3)) {
        res.status(413).json({ success: false, error: `Image size exceeds maximum limit of ${MAX_UPLOAD_BYTES / (1024 * 1024)}MB` });
        return false;
    }
    const decodedBytes = Buffer.from(base64Data, 'base64').length;
    if (decodedBytes === 0) {
        res.status(400).json({ success: false, error: 'Invalid or empty image payload' });
        return false;
    }
    if (decodedBytes > MAX_UPLOAD_BYTES) {
        res.status(413).json({ success: false, error: `Image size exceeds maximum limit of ${MAX_UPLOAD_BYTES / (1024 * 1024)}MB` });
        return false;
    }

    return true;
}

async function saveDiagnosisReport(req: AuthRequest, analysis: PlantImageAnalysis): Promise<string | null> {
    const { cropType } = req.body;
    // Save report telemetry
    let reportId: string | null = null;
    try {
        const reportTitle = `Plant Leaf Diagnosis - ${cropType || 'Unspecified Crop'}`;
        const userId = req.user?.userId || null;
        const dbResult = await query(`
            INSERT INTO reports (type, title, generated_by, content, status, created_at, updated_at)
            VALUES ($1, $2, $3, $4, 'completed', NOW(), NOW())
            RETURNING id
        `, [
            'disease_diagnosis',
            reportTitle,
            userId,
            JSON.stringify({ ...analysis, metadata: { cropType, generatedAt: new Date().toISOString() } })
        ]);
        if (dbResult.rows && dbResult.rows.length > 0) {
            reportId = dbResult.rows[0].id;
        }
    } catch (dbError) {
        logger.error('Failed to save disease diagnosis report telemetry:', dbError);
    }

    return reportId;
}

/** A symptom check, saved in the shape of a photo check's report so a shared card reads both. */
async function saveSymptomReport(req: AuthRequest, diagnosis: DiseaseDiagnosis[]): Promise<string | null> {
    const cropType = typeof req.body.cropType === 'string' && req.body.cropType.trim() ? req.body.cropType.trim() : undefined;
    const causes = diagnosis.toSorted((a, b) => b.confidence - a.confidence);
    try {
        const { rows } = await query<{ id: string }>(
            `INSERT INTO reports (type, title, generated_by, content, status, created_at, updated_at)
             VALUES ('symptom_diagnosis', $1, $2, $3, 'completed', NOW(), NOW()) RETURNING id`,
            [
                `Symptom check - ${cropType || 'Unspecified Crop'}`,
                req.user?.userId || null,
                JSON.stringify({
                    overallHealth: causes.length > 0 ? 'diseased' : 'unknown',
                    diseases: causes.map(cause => ({ disease: cause.disease, confidence: cause.confidence })),
                    stepKeys: plantDiseaseService.symptomStepKeys(causes.map(cause => cause.disease)),
                    metadata: { cropType, generatedAt: new Date().toISOString() },
                }),
            ],
        );
        return rows[0]?.id ?? null;
    } catch (error) {
        logger.error('Failed to save the symptom check for sharing:', error);
        return null;
    }
}

function parseDiagnosisConfidence(confidence: unknown): number | null {
    const parsed = typeof confidence === 'string' && confidence.trim() !== ''
        ? Number(confidence)
        : confidence;
    if (typeof parsed !== 'number' || !Number.isFinite(parsed) || parsed < 0) return null;
    if (parsed <= 1) return parsed;
    return parsed <= 100 ? parsed / 100 : null;
}

function recordImageOutbreakEvents(req: AuthRequest, analysis: PlantImageAnalysis, crop: string, reportId: string | null): void {
    // A still taken during a video call is recorded as such, so the history can say so.
    const source = req.body.capturedFrom === 'video_call' ? 'video_call' : 'ai_vision';
    recordDiagnosisEvents(req, Array.isArray(analysis.diseases) ? analysis.diseases : [], crop, source, reportId);
}

// Diagnose diseases from symptoms
router.post('/diagnose', allowedRoles, checkUsageLimit('ai_vision'), async (req: AuthRequest, res: Response) => {
    try {
        const { symptoms, cropType } = req.body;

        if (!symptoms || !Array.isArray(symptoms) || symptoms.length === 0) {
            return res.status(400).json({ success: false, error: 'Symptoms array is required' });
        }

        if (rejectUnsafeRecommendation(req, res)) return;

        const diagnosis = await plantDiseaseService.diagnoseFromSymptoms(symptoms, cropType);
        const userId = req.user?.userId;
        if (userId) {
            void logSensitiveAction(userId, 'disease_diagnosis_recommendation', {
                cropType: typeof cropType === 'string' ? cropType : null,
                resultCount: diagnosis.length,
                recommendations: diagnosis.map(result => ({
                    disease: result.disease,
                    confidence: result.confidence,
                    reviewStatus: result.reviewStatus,
                    evidenceStatus: result.provenance.evidenceStatus,
                    treatmentCount: result.treatment.length,
                })),
            });
        }

        recordSymptomOutbreakEvents(req, diagnosis);
        // Saved so it can be shared into a chat; the result itself is returned as before.
        const reportId = await saveSymptomReport(req, diagnosis);

        res.json({ success: true, data: diagnosis, reportId });
    } catch (error) {
        logger.error('Failed to diagnose disease:', error);
        safeError(res, 500, 'Failed to diagnose disease');
    }
});

// Analyze plant image with database log telemetry
router.post('/diagnose/image', allowedRoles, checkUsageLimit('ai_vision'), async (req: AuthRequest, res: Response) => {
    try {
        const { imageData, cropType } = req.body;

        if (!imageData) {
            return res.status(400).json({ success: false, error: 'Image data is required' });
        }

        if (!validatePlantImage(imageData, res)) return;

        if (rejectUnsafeRecommendation(req, res)) return;

        // Each diagnosis carries how it did on labelled photos of this crop; untested ones
        // are marked for the officer to confirm.
        const typedCrop = typeof cropType === 'string' && cropType.trim() ? cropType.trim() : undefined;
        const raw = await plantDiseaseService.analyzeImage(imageData, typedCrop);
        // No crop typed (the camera scanner sends none): the crop the model saw stands in.
        const crop = typedCrop ?? raw.detectedCrop ?? undefined;
        const analysis = await withValidation(raw, crop);
        if (analysis.recommendations.includes(ANALYSIS_UNAVAILABLE)) res.locals.usageNotMetered = true;

        const reportId = await saveDiagnosisReport(req, analysis);

        recordImageOutbreakEvents(req, analysis, crop ?? 'unspecified', reportId);

        res.json({ success: true, data: { ...analysis, reportId } });
    } catch (error) {
        logger.error('Failed to analyze image:', error);
        safeError(res, 500, 'Failed to analyze image');
    }
});

// Analyze soil image with database log telemetry
router.post('/diagnose/soil', allowedRoles, checkUsageLimit('ai_vision'), async (req: AuthRequest, res: Response) => {
    try {
        const { imageData, cropType, details } = req.body;

        if (!imageData) {
            return res.status(400).json({ success: false, error: 'Soil image data is required' });
        }

        // Validate file size (max 10MB decoded) before heap allocation
        // Handle data URLs: split on comma, take everything after the first comma.
        // If no comma exists, treat the whole string as base64.
        const commaIdx = imageData.indexOf(',');
        const base64Data = commaIdx >= 0 ? imageData.slice(commaIdx + 1) : imageData;
        if (base64Data.length > Math.ceil(MAX_UPLOAD_BYTES * 4 / 3)) {
            return res.status(413).json({ success: false, error: `Soil image size exceeds maximum limit of ${MAX_UPLOAD_BYTES / (1024 * 1024)}MB` });
        }
        const decodedBytes = Buffer.from(base64Data, 'base64').length;
        if (decodedBytes === 0) {
            return res.status(400).json({ success: false, error: 'Invalid or empty soil image payload' });
        }
        if (decodedBytes > MAX_UPLOAD_BYTES) {
            return res.status(413).json({ success: false, error: `Soil image size exceeds maximum limit of ${MAX_UPLOAD_BYTES / (1024 * 1024)}MB` });
        }

        const enrichedDetails = cropType ? { ...(details || {}), targetCrop: cropType } : details;
        const analysis = await plantDiseaseService.analyzeSoilImage(imageData, enrichedDetails);

        // Save report telemetry
        let reportId: string | null = null;
        try {
            const reportTitle = `Soil Diagnostics - ${cropType || 'General Farm'}`;
            const userId = req.user?.userId || null;
            const dbResult = await query(`
                INSERT INTO reports (type, title, generated_by, content, status, created_at, updated_at)
                VALUES ($1, $2, $3, $4, 'completed', NOW(), NOW())
                RETURNING id
            `, [
                'soil_diagnostic',
                reportTitle,
                userId,
                JSON.stringify({ ...analysis, metadata: { cropType, details, generatedAt: new Date().toISOString() } })
            ]);
            if (dbResult.rows && dbResult.rows.length > 0) {
                reportId = dbResult.rows[0].id;
            }
        } catch (dbError) {
            logger.error('Failed to save soil diagnostic report telemetry:', dbError);
        }

        res.json({ success: true, data: { ...analysis, reportId } });
    } catch (error) {
        logger.error('Failed to analyze soil image:', error);
        safeError(res, 500, 'Failed to analyze soil image');
    }
});

export default router;
