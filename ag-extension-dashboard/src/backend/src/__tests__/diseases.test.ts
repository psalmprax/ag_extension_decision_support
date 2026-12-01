import request from 'supertest';
import app from '../app';
import { makeOfficerToken } from './helpers/setupMocks';
import { outbreakService } from '../services/outbreakService';
import { plantDiseaseService } from '../services/plantDiseaseService';

// Mocks
jest.mock('../services/databaseService', () => ({
    initializeDatabase: jest.fn(),
    getPool: jest.fn(() => ({ query: jest.fn() })),
    query: jest.fn(async (sql: string) => ({
        rows: sql.includes('FROM user_sessions')
            ? [{ is_revoked: false, is_active: true, expires_at: '2099-01-01T00:00:00Z' }]
            : [{ id: 'rep-1' }],
        rowCount: 1,
    })),
}));

jest.mock('../services/cacheService', () => ({
    initializeDatabase: jest.fn(),
    getCache: jest.fn(() => null),
    cacheGet: jest.fn().mockResolvedValue(null),
    cacheSet: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../services/access/farmerScope', () => ({ ...jest.requireActual('../services/access/farmerScope'), requestCanSeeFarmer: jest.fn().mockResolvedValue(true) }));
jest.mock('../services/outbreakService', () => ({
    outbreakService: {
        recordDiagnosisEvent: jest.fn().mockResolvedValue(undefined),
    },
}));

jest.mock('../services/usageService', () => ({
    usageService: {
        checkLimit: jest.fn().mockResolvedValue({ allowed: true }),
        incrementUsageBy: jest.fn().mockResolvedValue(undefined),
    },
    checkUsageLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock('../middleware/usageMiddleware', () => ({
    checkUsageLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

describe('Diseases Route — Outbreak Intelligence Event Recording', () => {
    let officerToken: string;

    beforeAll(() => {
        officerToken = makeOfficerToken({ userId: 'off-1', role: 'extension_officer' });
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it.each([
        ['/diagnose', { symptoms: ['wilting'] }],
        ['/diagnose/image', { imageData: 'aW1hZ2U=' }],
    ])('rejects unsafe recommendations before diagnosis on %s', async (path, payload) => {
        const symptoms = jest.spyOn(plantDiseaseService, 'diagnoseFromSymptoms');
        const image = jest.spyOn(plantDiseaseService, 'analyzeImage');
        const response = await request(app)
            .post(`/api/v1/ai/diseases${path}`)
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ ...payload, cropType: 'tomato', jurisdiction: 'UNKNOWN', pesticideName: 'Unregistered product', pesticideMlHa: 1 });

        expect(response.status).toBe(422);
        expect(response.body.regulatoryDecision.status).toBe('HARD_REJECTION');
        expect(symptoms).not.toHaveBeenCalled();
        expect(image).not.toHaveBeenCalled();
        expect(outbreakService.recordDiagnosisEvent).not.toHaveBeenCalled();
    });

    it('rejects an empty decoded image before analysis', async () => {
        const image = jest.spyOn(plantDiseaseService, 'analyzeImage');
        const response = await request(app)
            .post('/api/v1/ai/diseases/diagnose/image')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ imageData: '====' });
        expect(response.status).toBe(400);
        expect(response.body.error).toBe('Invalid or empty image payload');
        expect(image).not.toHaveBeenCalled();
    });

    it('POST /api/v1/diseases/diagnose triggers outbreakService.recordDiagnosisEvent for high confidence results', async () => {
        const highConfidenceDiagnosis = {
            disease: 'Maize Lethal Necrosis',
            confidence: 0.85,
            reviewStatus: 'ready' as const,
            provenance: {
                evidenceStatus: 'verified_source' as const,
                source: 'test',
                sourceUrl: null,
                sourceTimestamp: null,
                provider: 'test',
                model: 'test',
                generatedAt: new Date().toISOString(),
            },
            safetyNotice: 'Notice',
            severity: 'severe' as const,
            description: 'Severe necrosis',
            symptoms: ['wilting', 'yellowing'],
            treatment: ['Destroy crop'],
            prevention: ['Clean seed'],
        };
        jest.spyOn(plantDiseaseService, 'diagnoseFromSymptoms').mockResolvedValueOnce([
            highConfidenceDiagnosis,
            { ...highConfidenceDiagnosis, disease: 'Low confidence match', confidence: 0.49 },
        ]);

        const response = await request(app)
            .post('/api/v1/ai/diseases/diagnose')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({
                symptoms: ['yellowing', 'wilting'],
                cropType: 'Maize',
                district: 'Lilongwe',
                farmerId: 'farm-123',
            });

        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
        // The check is saved so it can be shared into a chat, likeliest cause first.
        expect(response.body.reportId).toBe('rep-1');
        const { query } = jest.requireMock('../services/databaseService') as { query: jest.Mock };
        const saved = query.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes("VALUES ('symptom_diagnosis'"));
        expect(saved?.[1][0]).toBe('Symptom check - Maize');
        expect(saved?.[1][1]).toBe('off-1');
        expect(JSON.parse(String(saved?.[1][2]))).toMatchObject({
            overallHealth: 'diseased',
            diseases: [{ disease: 'Maize Lethal Necrosis', confidence: 0.85 }, { disease: 'Low confidence match', confidence: 0.49 }],
            stepKeys: expect.any(Array),
            metadata: { cropType: 'Maize' },
        });
        await new Promise(resolve => setImmediate(resolve));
        expect(outbreakService.recordDiagnosisEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                crop: 'Maize',
                diseaseLabel: 'Maize Lethal Necrosis',
                confidence: 0.85,
                district: 'Lilongwe',
                farmerId: 'farm-123',
                source: 'symptom_diagnosis',
            })
        );
        // Every check is kept for the history; outbreak counts filter by confidence themselves.
        expect(outbreakService.recordDiagnosisEvent).toHaveBeenCalledTimes(2);
    });

    it('POST /api/v1/diseases/diagnose/image triggers outbreakService.recordDiagnosisEvent for detected diseases', async () => {
        const highConfidenceDisease = {
            disease: 'Banana Bacterial Wilt',
            confidence: 0.9,
            reviewStatus: 'ready' as const,
            provenance: {
                evidenceStatus: 'verified_source' as const,
                source: 'test',
                sourceUrl: null,
                sourceTimestamp: null,
                provider: 'test',
                model: 'test',
                generatedAt: new Date().toISOString(),
            },
            safetyNotice: 'Notice',
            severity: 'severe' as const,
            description: 'Bacterial wilt',
            symptoms: ['wilting'],
            treatment: ['Eradication'],
            prevention: ['Sterile tools'],
        };
        jest.spyOn(plantDiseaseService, 'analyzeImage').mockResolvedValueOnce({
            overallHealth: 'diseased',
            diseases: [
                highConfidenceDisease,
                { ...highConfidenceDisease, disease: 'Low confidence possible match', confidence: 0.49 },
            ],
            nutrientDeficiencies: [],
            recommendations: ['Report to agricultural officer'],
            confidence: 0.9,
            reviewStatus: 'ready',
            provenance: {
                evidenceStatus: 'verified_source',
                source: 'test',
                sourceUrl: null,
                sourceTimestamp: null,
                provider: 'test',
                model: 'test',
                generatedAt: new Date().toISOString(),
            },
        });

        // Small 1x1 png base64
        const dummyImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

        const response = await request(app)
            .post('/api/v1/ai/diseases/diagnose/image')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({
                imageData: dummyImage,
                cropType: 'Banana',
                district: 'Kasungu',
                farmerId: 'farm-456',
            });

        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
        await new Promise(resolve => setImmediate(resolve));
        expect(outbreakService.recordDiagnosisEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                crop: 'Banana',
                diseaseLabel: 'Banana Bacterial Wilt',
                confidence: 0.9,
                district: 'Kasungu',
                farmerId: 'farm-456',
                source: 'ai_vision',
            })
        );
        // Every check is kept for the history; outbreak counts filter by confidence themselves.
        expect(outbreakService.recordDiagnosisEvent).toHaveBeenCalledTimes(2);
    });
    it('a farmer’s photo check is recorded on their farmer record, with the crop the model saw when none was typed', async () => {
        const farmerToken = makeOfficerToken({ userId: 'user-farmer-1', role: 'farmer' });
        const analyze = jest.spyOn(plantDiseaseService, 'analyzeImage').mockResolvedValueOnce({
            overallHealth: 'stressed',
            detectedCrop: 'cassava',
            diseases: [{
                disease: 'Cassava mosaic disease', confidence: 0.3, reviewStatus: 'needs_expert_review', safetyNotice: 'Notice', severity: 'mild',
                description: 'Virus', symptoms: [], treatment: [], prevention: [],
                provenance: { evidenceStatus: 'no_verified_source', source: 'test', sourceUrl: null, sourceTimestamp: null, provider: null, model: null, generatedAt: new Date().toISOString() },
            }],
            nutrientDeficiencies: [], recommendations: [], confidence: 0.3, reviewStatus: 'needs_expert_review',
            provenance: { evidenceStatus: 'no_verified_source', source: 'test', sourceUrl: null, sourceTimestamp: null, provider: null, model: null, generatedAt: new Date().toISOString() },
        });
        const response = await request(app)
            .post('/api/v1/ai/diseases/diagnose/image')
            .set('Authorization', `Bearer ${farmerToken}`)
            .send({ imageData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' });
        expect(response.status).toBe(200);
        expect(analyze).toHaveBeenCalledWith(expect.any(String), undefined);
        await new Promise(resolve => setImmediate(resolve));
        // The database mock answers the farmer-record lookup with id "rep-1".
        expect(outbreakService.recordDiagnosisEvent).toHaveBeenCalledWith(expect.objectContaining({
            farmerId: 'rep-1', userId: 'user-farmer-1', crop: 'cassava', confidence: 0.3, source: 'ai_vision',
        }));
    });
    it('a still from a video call is recorded as a video-call check against the farmer named', async () => {
        const officerToken = makeOfficerToken();
        jest.spyOn(plantDiseaseService, 'analyzeImage').mockResolvedValueOnce({
            overallHealth: 'stressed',
            detectedCrop: 'maize',
            diseases: [{
                disease: 'Leaf rust', confidence: 0.6, reviewStatus: 'needs_expert_review', safetyNotice: 'Notice', severity: 'mild',
                description: 'Spots', symptoms: [], treatment: [], prevention: [],
                provenance: { evidenceStatus: 'no_verified_source', source: 'test', sourceUrl: null, sourceTimestamp: null, provider: null, model: null, generatedAt: new Date().toISOString() },
            }],
            nutrientDeficiencies: [], recommendations: [], confidence: 0.6, reviewStatus: 'needs_expert_review',
            provenance: { evidenceStatus: 'no_verified_source', source: 'test', sourceUrl: null, sourceTimestamp: null, provider: null, model: null, generatedAt: new Date().toISOString() },
        });
        const response = await request(app)
            .post('/api/v1/ai/diseases/diagnose/image')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ imageData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', farmerId: 'farm-123', capturedFrom: 'video_call' });
        expect(response.status).toBe(200);
        await new Promise(resolve => setImmediate(resolve));
        expect(outbreakService.recordDiagnosisEvent).toHaveBeenCalledWith(expect.objectContaining({
            farmerId: 'farm-123', crop: 'maize', source: 'video_call',
        }));
    });
});
