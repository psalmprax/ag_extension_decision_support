import request from 'supertest';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import diseaseRouter from '@/routes/diseases';
import { query, type TypedQueryResult } from '@/services/databaseService';

jest.mock('@/services/plantDiseaseService', () => ({
    plantDiseaseService: {
        getAllDiseases: jest.fn(() => []),
        getDiseaseInfo: jest.fn(() => null),
        diagnoseFromSymptoms: jest.fn(async () => []),
        analyzeImage: jest.fn(),
        analyzeSoilImage: jest.fn(),
    },
}));
jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/middleware/authorize', () => ({
    authorize: () => (_req: Request, _res: Response, next: NextFunction) => next(),
    optionalAuth: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('@/middleware/usageMiddleware', () => ({
    checkUsageLimit: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('@/middleware/auditMiddleware', () => ({ logSensitiveAction: jest.fn(async () => undefined) }));
jest.mock('@/services/outbreakService', () => ({
    outbreakService: { recordDiagnosisEvent: jest.fn(async () => undefined) },
}));
jest.mock('@/services/security/agronomicSafetyGuard', () => ({
    agronomicSafetyGuard: { validateStructuredMetrics: jest.fn(() => ({ regulatoryDecision: { status: 'ALLOWED' } })) },
}));

// The real authorize middleware is replaced above, so the identity is injected
// here; headers let a single app serve both the officer and admin cases.
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    (req as unknown as { user: { userId: string; role: string } }).user = {
        userId: req.get('x-test-user') ?? 'officer-1',
        role: req.get('x-test-role') ?? 'extension_officer',
    };
    next();
});
app.use('/api/ai/diseases', diseaseRouter);

const mockQuery = query as jest.MockedFunction<typeof query>;

const rows = [
    {
        id: 'diag-1',
        farmer_id: 'farmer-1',
        district: 'Nakuru',
        crop: 'maize',
        disease_label: 'Maize rust',
        confidence: '0.82',
        source: 'ai_vision',
        created_at: '2026-11-01T10:00:00.000Z',
        has_result: true,
    },
];

function asOfficer(userId = 'officer-1') {
    return request(app).get('/api/ai/diseases/history').set('x-test-user', userId);
}

beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockResolvedValue({ rows, rowCount: rows.length });
});

describe('GET /api/ai/diseases/history', () => {
    it('reads the caller own diagnoses and maps them to the API shape', async () => {
        const res = await asOfficer().expect(200);

        expect(res.body.data.items).toEqual([
            {
                id: 'diag-1',
                farmerId: 'farmer-1',
                district: 'Nakuru',
                crop: 'maize',
                diseaseLabel: 'Maize rust',
                confidence: 0.82,
                source: 'ai_vision',
                createdAt: '2026-11-01T10:00:00.000Z',
                hasResult: true,
            },
        ]);
        expect(res.body.data).toMatchObject({ limit: 25, offset: 0 });
        expect(String(mockQuery.mock.calls[0][0])).toContain('WHERE user_id = $1');
        expect(mockQuery.mock.calls[0][1]).toEqual(['officer-1', 25, 0]);
    });

    it('refuses another account history for a non-admin caller', async () => {
        const res = await asOfficer().query({ userId: 'someone-else' }).expect(403);

        expect(res.body.success).toBe(false);
        expect(mockQuery).not.toHaveBeenCalled();
    });

    it('lets an administrator audit another account', async () => {
        const res = await request(app)
            .get('/api/ai/diseases/history')
            .query({ userId: 'farmer-1' })
            .set('x-test-user', 'admin-1')
            .set('x-test-role', 'admin')
            .expect(200);

        expect(res.body.data.items).toHaveLength(1);
        expect(mockQuery.mock.calls[0][1]).toEqual(['farmer-1', 25, 0]);
    });

    it('clamps the page size and rejects negative offsets', async () => {
        await asOfficer().query({ limit: '500', offset: '-10' }).expect(200);

        expect(mockQuery.mock.calls[0][1]).toEqual(['officer-1', 100, 0]);
    });
});

describe('searching the history', () => {
    it('matches the problem, crop or district, with the search taken literally', async () => {
        await asOfficer().query({ q: '  50%_rust ' }).expect(200);

        const [sql, params] = mockQuery.mock.calls[0];
        expect(String(sql)).toContain('disease_label ILIKE $4 OR crop ILIKE $4 OR district ILIKE $4');
        expect(params).toEqual(['officer-1', 25, 0, '%50\\%\\_rust%']);
    });

    it('ignores an empty search', async () => {
        await asOfficer().query({ q: '   ' }).expect(200);

        expect(String(mockQuery.mock.calls[0][0])).not.toContain('ILIKE');
        expect(mockQuery.mock.calls[0][1]).toEqual(['officer-1', 25, 0]);
    });
});

describe('GET /api/ai/diseases/history/:id/result', () => {
    const ID = '0b6c3f2e-9d6a-4c51-8d0e-3a1f2b4c5d6e';
    const analysis = { overallHealth: 'stressed', diseases: [{ disease: 'Cassava leaf spot', confidence: 0.6 }], recommendations: [] };
    interface SavedResultRow { id: string; user_id: string; created_at: string; content: unknown }
    const saved = (userId: string, content: unknown): TypedQueryResult<SavedResultRow> => ({
        rows: [{ id: ID, user_id: userId, created_at: '2026-11-30T05:00:00.000Z', content }],
        rowCount: 1,
    });

    it('gives the caller the full result saved with their check, without the bookkeeping', async () => {
        mockQuery.mockResolvedValueOnce(saved('officer-1', { ...analysis, metadata: { cropType: 'cassava', generatedAt: 'x' } }));

        const res = await request(app).get(`/api/ai/diseases/history/${ID}/result`).set('x-test-user', 'officer-1').expect(200);

        expect(res.body.data).toEqual({ id: ID, createdAt: '2026-11-30T05:00:00.000Z', cropType: 'cassava', analysis });
        expect(String(mockQuery.mock.calls[0][0])).toContain("r.type = 'disease_diagnosis'");
        expect(mockQuery.mock.calls[0][1]).toEqual([ID]);
    });

    it('reads a result stored as text too', async () => {
        mockQuery.mockResolvedValueOnce(saved('officer-1', JSON.stringify(analysis)));

        const res = await request(app).get(`/api/ai/diseases/history/${ID}/result`).set('x-test-user', 'officer-1').expect(200);

        expect(res.body.data).toMatchObject({ cropType: null, analysis });
    });

    it('answers "not found" for someone else\'s check, and lets an administrator read it', async () => {
        mockQuery.mockResolvedValue(saved('officer-2', analysis));

        await request(app).get(`/api/ai/diseases/history/${ID}/result`).set('x-test-user', 'officer-1').expect(404);
        await request(app).get(`/api/ai/diseases/history/${ID}/result`)
            .set('x-test-user', 'admin-1').set('x-test-role', 'admin').expect(200);
    });

    it('answers "not found" when no full result was saved, or the id is not one', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
        await request(app).get(`/api/ai/diseases/history/${ID}/result`).expect(404);

        await request(app).get('/api/ai/diseases/history/not-an-id/result').expect(404);
        expect(mockQuery).toHaveBeenCalledTimes(1);
    });
});
