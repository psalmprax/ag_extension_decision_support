jest.mock('@/services/databaseService', () => {
    // Work inside a transaction goes to the same query mock, so tests see every statement in order.
    const query = jest.fn();
    return { query, withTransaction: jest.fn(async (work: (client: { query: typeof query }) => unknown) => work({ query })) };
});
jest.mock('@/services/uploadService', () => ({ readStoredUpload: jest.fn().mockResolvedValue(Buffer.from('jpeg')) }));
jest.mock('@/services/plantDiseaseService', () => ({ plantDiseaseService: { analyzeImage: jest.fn() } }));
jest.mock('@/services/access/farmerScope', () => ({ canSeeFarmer: jest.fn() }));

import { query, withTransaction } from '@/services/databaseService';
import { plantDiseaseService, type DiagnosticProvenance, type PlantImageAnalysis } from '@/services/plantDiseaseService';
import { canSeeFarmer } from '@/services/access/farmerScope';
import { matchesLabel, normaliseLabel, topPrediction } from '@/services/diagnosisTests/matching';
import { modelIdentity, validationFor, withValidation, MIN_SAMPLES, MIN_INDEPENDENT_UNITS, wilsonLowerBound } from '@/services/diagnosisTests/gate';
import { measuredModel, runEvaluation } from '@/services/diagnosisTests/evaluate';
import { addTestImage, listClasses, TestSetError } from '@/services/diagnosisTests/testSet';

const mockQuery = query as jest.Mock;
beforeEach(() => { mockQuery.mockReset(); jest.clearAllMocks(); });

describe('matching a diagnosis to the label', () => {
    it('accepts a longer name for the same problem', () => {
        expect(matchesLabel('Maize Lethal Necrosis Disease (MLND)', 'maize lethal necrosis')).toBe(true);
        expect(matchesLabel('Northern Leaf Blight', 'northern leaf blight')).toBe(true);
    });

    it('does not accept a different or vaguer problem', () => {
        expect(matchesLabel('Leaf blight', 'northern leaf blight')).toBe(false);
        expect(matchesLabel('Gray leaf spot', 'northern leaf blight')).toBe(false);
    });

    it('accepts the other common name, spelling or plural of the same problem', () => {
        expect(matchesLabel('Grey Leaf Spot (Cercospora zeae-maydis)', 'gray leaf spot')).toBe(true);
        expect(matchesLabel('Stripe Rust (Puccinia striiformis)', 'yellow rust')).toBe(true);
        expect(matchesLabel('Black Rust', 'stem rust')).toBe(true);
        expect(matchesLabel('Brown Rust (Puccinia triticina)', 'leaf rust')).toBe(true);
        expect(matchesLabel('Fusarium Head Blight', 'scab')).toBe(true);
        expect(matchesLabel('Cotton Mealybug (Phenacoccus solenopsis)', 'mealy bug')).toBe(true);
        expect(matchesLabel('Aphids', 'aphid')).toBe(true);
        expect(matchesLabel('Whiteflies (Bemisia tabaci)', 'whitefly')).toBe(true);
        expect(matchesLabel('Fall Army Worm', 'fall armyworm')).toBe(true);
        expect(matchesLabel('Brown Rusts', 'leaf rust')).toBe(true);
        expect(matchesLabel('Stripe rusts', 'yellow rust')).toBe(true);
        expect(matchesLabel('Maize Stalk Borer (Busseola fusca)', 'stem borer')).toBe(true);
        expect(matchesLabel('Cob Rot', 'ear rot')).toBe(true);
        expect(matchesLabel('Cotton Stainer (Dysdercus spp.)', 'red cotton bug')).toBe(true);
    });

    it('still tells apart problems that only share a word', () => {
        expect(matchesLabel('Yellow Rust', 'stem rust')).toBe(false);
        expect(matchesLabel('Leaf Rust', 'stem rust')).toBe(false);
        expect(matchesLabel('Pink Bollworm', 'american bollworm')).toBe(false);
        expect(matchesLabel('Leaf Blight', 'scab')).toBe(false);
    });

    it('reads a photo with no disease as healthy', () => {
        expect(topPrediction({ overallHealth: 'healthy', diseases: [] }).name).toBe('healthy');
        expect(normaliseLabel('  Leaf  Rust ')).toBe('leaf rust');
    });
});

describe('what a farmer is told', () => {
    const passing = { label: 'northern leaf blight', samples: MIN_SAMPLES, correct: MIN_SAMPLES, independent_units: MIN_INDEPENDENT_UNITS };

    it('marks a diagnosis tested only with enough photos, enough of them right', () => {
        expect(validationFor('Northern Leaf Blight', [passing]).status).toBe('tested');
        expect(validationFor('Northern Leaf Blight', [{ ...passing, correct: Math.floor(MIN_SAMPLES / 2) }]).status).toBe('below_threshold');
        expect(validationFor('Northern Leaf Blight', [{ ...passing, samples: 3, correct: 3 }]).status).toBe('below_threshold');
        expect(validationFor('Common rust', [passing]).status).toBe('not_tested');
    });

    it('judges a diagnosis on the most specific matching class, whatever order the rows come in', () => {
        const loose = { label: 'rust', samples: MIN_SAMPLES, correct: MIN_SAMPLES, independent_units: MIN_INDEPENDENT_UNITS };
        const exact = { label: 'leaf rust', samples: 5, correct: 2, independent_units: MIN_INDEPENDENT_UNITS };
        for (const rows of [[loose, exact], [exact, loose]]) {
            expect(validationFor('Leaf Rust', rows)).toMatchObject({ status: 'below_threshold', samples: 5, accuracy: 0.4, independentUnits: MIN_INDEPENDENT_UNITS });
        }
    });

    it('adds up classes that name the same problem under two names', () => {
        const half = Math.ceil(MIN_SAMPLES / 2);
        const stripe = { label: 'stripe rust', samples: half, correct: half, independent_units: MIN_INDEPENDENT_UNITS };
        const yellow = { label: 'yellow rust', samples: String(half) as unknown as number, correct: half, independent_units: MIN_INDEPENDENT_UNITS };
        for (const rows of [[stripe, yellow], [yellow, stripe]]) {
            expect(validationFor('Yellow Rust (Puccinia striiformis)', rows)).toMatchObject({ status: 'tested', samples: 2 * half, accuracy: 1, independentUnits: MIN_INDEPENDENT_UNITS });
        }
    });

    /** A complete photo analysis naming common rust, from the given model: the compiler checks its shape. */
    const rustAnalysis = (answeredBy: Pick<DiagnosticProvenance, 'provider' | 'model'>): PlantImageAnalysis => {
        const provenance: DiagnosticProvenance = {
            evidenceStatus: 'no_verified_source', source: 'AI vision analysis', sourceUrl: null, sourceTimestamp: null,
            generatedAt: '2026-12-06T00:00:00.000Z', ...answeredBy,
        };
        return {
            overallHealth: 'diseased', confidence: 95, reviewStatus: 'ready', nutrientDeficiencies: [], recommendations: [], provenance,
            diseases: [{
                disease: 'Common rust', confidence: 95, reviewStatus: 'ready', provenance, safetyNotice: '', severity: 'moderate',
                description: '', symptoms: [], treatment: [], prevention: [],
            }],
        };
    };

    it('does not pass on photo count alone when the sample lacks independent farms', () => {
        const tooFewFarms = { ...passing, independent_units: MIN_INDEPENDENT_UNITS - 1 };
        expect(validationFor('Northern Leaf Blight', [tooFewFarms]).status).toBe('below_threshold');
    });

    it('uses the Wilson lower confidence bound rather than the point estimate', () => {
        expect(wilsonLowerBound(MIN_SAMPLES, MIN_SAMPLES)).toBeGreaterThan(0.85);
        expect(wilsonLowerBound(Math.round(MIN_SAMPLES * 0.86), MIN_SAMPLES)).toBeLessThan(0.85);
    });

    it('does not pass on photo count alone when the sample lacks independent farms', () => {
        expect(validationFor('Northern Leaf Blight', [
            { ...passing, independent_units: MIN_INDEPENDENT_UNITS - 1 },
        ]).status).toBe('below_threshold');
    });

    it('uses the Wilson lower confidence bound rather than point accuracy', () => {
        expect(wilsonLowerBound(MIN_SAMPLES, MIN_SAMPLES)).toBeGreaterThan(0.85);
        expect(wilsonLowerBound(Math.round(MIN_SAMPLES * 0.86), MIN_SAMPLES)).toBeLessThan(0.85);
    });

    it('sends an untested diagnosis to the officer, however sure the AI is', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });
        const result = await withValidation(rustAnalysis({ provider: 'AIMixHub', model: 'gemini-3.5-flash' }), 'Maize');
        expect(result.reviewStatus).toBe('needs_expert_review');
        expect(result.validation).toEqual({ status: 'not_tested', samples: 0, accuracy: null, accuracyLower95: null, independentUnits: 0 });
    });

    it('judges a diagnosis only on test results from the model that gave it', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ label: 'common rust', samples: MIN_SAMPLES, correct: MIN_SAMPLES, independent_units: MIN_INDEPENDENT_UNITS }] });
        const result = await withValidation(rustAnalysis({ provider: 'AIMixHub', model: 'gemini-3.5-flash' }), 'Maize');

        const [sql, params] = mockQuery.mock.calls[0];
        expect(String(sql)).toMatch(/WITH latest_run AS/);
        expect(String(sql)).toMatch(/status = 'finished' AND model = \$2/);
        expect(String(sql)).toMatch(/a\.review_status = 'approved'/);
        expect(String(sql)).toMatch(/data_consents/);
        expect(params).toEqual(['maize', 'AIMixHub/gemini-3.5-flash']);
        expect(result.validation?.status).toBe('tested');
    });

    it('never calls a diagnosis tested when it cannot tell which model gave it', async () => {
        const result = await withValidation(rustAnalysis({ provider: 'AIMixHub', model: null }), 'Maize');
        expect(mockQuery).not.toHaveBeenCalled();
        expect(result.reviewStatus).toBe('needs_expert_review');
        expect(result.validation?.status).toBe('not_tested');
    });

    it('names a model the same way for diagnoses and test runs', () => {
        expect(modelIdentity({ provider: 'AIMixHub', model: ' gemini-3.5-flash ' })).toBe('AIMixHub/gemini-3.5-flash');
        expect(modelIdentity({ provider: null, model: 'llava' })).toBe('unknown provider/llava');
        expect(modelIdentity({ provider: 'OpenRouter', model: '' })).toBeNull();
        expect(modelIdentity(undefined)).toBeNull();
    });

    it('keeps two long model names apart instead of cutting them to the same 200 characters', () => {
        const stem = 'x'.repeat(250);
        const first = modelIdentity({ provider: 'OpenRouter', model: `${stem}-a` });
        const second = modelIdentity({ provider: 'OpenRouter', model: `${stem}-b` });
        expect(first).not.toBe(second);
        expect(first!.length).toBeLessThanOrEqual(200);
        expect(first).toContain('/');
    });
});

describe('a test run', () => {
    const answeredBy = { provider: 'AIMixHub', model: 'gemini-3.5-flash' };

    it('counts right and wrong answers and records the result per class', async () => {
        (plantDiseaseService.analyzeImage as jest.Mock)
            .mockResolvedValueOnce({ overallHealth: 'diseased', diseases: [{ disease: 'Northern Leaf Blight', confidence: 80 }], provenance: answeredBy })
            .mockResolvedValueOnce({ overallHealth: 'diseased', diseases: [{ disease: 'Gray leaf spot', confidence: 70 }], provenance: answeredBy });
        mockQuery.mockResolvedValue({ rows: [] });
        await runEvaluation('run-1', [
            { id: 'p1', crop: 'maize', label: 'northern leaf blight', storage_key: 'a.jpg', sha256: 'a'.repeat(64) },
            { id: 'p2', crop: 'maize', label: 'northern leaf blight', storage_key: 'b.jpg', sha256: 'b'.repeat(64) },
        ]);
        const results = mockQuery.mock.calls.filter(call => String(call[0]).includes('INSERT INTO diagnosis_eval_results'));
        expect(results.map(call => call[1][4])).toEqual([true, false]);
        expect(results.map(call => call[1][5])).toEqual(['AIMixHub/gemini-3.5-flash', 'AIMixHub/gemini-3.5-flash']);
        const sql = mockQuery.mock.calls.map(call => String(call[0]));
        expect(sql.some(s => s.includes('INSERT INTO diagnosis_class_status'))).toBe(true);
        expect(sql.some(s => s.includes("status = 'finished'"))).toBe(true);
        // The run records the model that actually answered its photos, which the gate then matches.
        const finished = mockQuery.mock.calls.find(call => String(call[0]).includes("status = 'finished'"));
        expect(finished?.[1]).toEqual(['run-1', 'AIMixHub/gemini-3.5-flash']);
        // The class results and the model they were measured on are written together.
        expect(withTransaction).toHaveBeenCalledTimes(1);
    });

    it('records separate model-level scores when a fallback answers part of the run', async () => {
        (plantDiseaseService.analyzeImage as jest.Mock)
            .mockResolvedValueOnce({ overallHealth: 'diseased', diseases: [{ disease: 'Northern Leaf Blight', confidence: 80 }], provenance: answeredBy })
            .mockResolvedValueOnce({ overallHealth: 'diseased', diseases: [{ disease: 'Northern Leaf Blight', confidence: 60 }], provenance: { provider: 'OpenRouter', model: 'llava' } });
        mockQuery.mockResolvedValue({ rows: [] });
        await runEvaluation('run-2', [
            { id: 'p1', crop: 'maize', label: 'northern leaf blight', storage_key: 'a.jpg', sha256: 'a'.repeat(64) },
            { id: 'p2', crop: 'maize', label: 'northern leaf blight', storage_key: 'b.jpg', sha256: 'b'.repeat(64) },
        ]);
        const sql = mockQuery.mock.calls.map(call => String(call[0]));
        expect(sql.some(s => s.includes('DELETE FROM diagnosis_class_status'))).toBe(true);
        expect(sql.some(s => s.includes('INSERT INTO diagnosis_class_status'))).toBe(true);
        expect(sql.some(s => s.includes('GROUP BY t.crop, t.label, r.model'))).toBe(true);
        const finished = mockQuery.mock.calls.find(call => String(call[0]).includes("status = 'finished'"));
        expect(finished?.[1]).toEqual(['run-2', 'more than one model']);
        const perPhotoModels = mockQuery.mock.calls
            .filter(call => String(call[0]).includes('INSERT INTO diagnosis_eval_results'))
            .map(call => call[1][5]);
        expect(perPhotoModels).toEqual(['AIMixHub/gemini-3.5-flash', 'OpenRouter/llava']);
    });

    it('vouches for no model when its photos were answered by more than one, or by an unnamed one', () => {
        expect(measuredModel(['AIMixHub/gemini-3.5-flash', 'AIMixHub/gemini-3.5-flash'])).toBe('AIMixHub/gemini-3.5-flash');
        expect(measuredModel(['AIMixHub/gemini-3.5-flash', 'OpenRouter/llava'])).toBe('more than one model');
        expect(measuredModel(['AIMixHub/gemini-3.5-flash', null])).toBe('unnamed model');
        expect(measuredModel([])).toBeNull();
    });
});

describe('labelling photos', () => {
    const officer = { userId: 'officer-1', role: 'extension_officer' };

    it('lets an officer label a photo of a farmer they serve, as a field confirmation', async () => {
        mockQuery
            .mockResolvedValueOnce({ rows: [{ owner_user_id: 'farmer-user', farmer_id: 'f1', mime_type: 'image/jpeg' }] })
            .mockResolvedValueOnce({ rows: [{ id: 't1' }] });
        (canSeeFarmer as jest.Mock).mockResolvedValueOnce(true);
        await expect(addTestImage(officer, { uploadId: 'u1', crop: 'Maize', label: 'Northern leaf blight' })).resolves.toEqual({ id: 't1' });
        expect(mockQuery.mock.calls[1][1]).toEqual(['u1', 'maize', 'northern leaf blight', 'officer_confirmation', null, 'officer-1']);
    });

    it('refuses a photo of another officer’s farmer, without saying it exists', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ owner_user_id: 'someone', farmer_id: 'f2', mime_type: 'image/jpeg' }] });
        (canSeeFarmer as jest.Mock).mockResolvedValueOnce(false);
        await expect(addTestImage(officer, { uploadId: 'u2', crop: 'maize', label: 'rust' })).rejects.toThrow(new TestSetError('Photo not found', 404));
    });
});

describe('the test set as the administrator sees it', () => {
    it('counts a class as tested only on results measured on a named model, as farmers are told', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ crop: 'maize', label: 'common rust', photos: '24', field_confirmed: '3', samples: 24, correct: 22 }] });
        const rows = await listClasses();
        const sql = String(mockQuery.mock.calls[0][0]);
        expect(sql).toMatch(/JOIN diagnosis_dataset_assets a/);
        expect(sql).toMatch(/n\.disposition = 'accepted'/);
        expect(sql).toMatch(/a\.split = 'test'/);
        expect(rows).toEqual([{ crop: 'maize', label: 'common rust', photos: 24, fieldConfirmed: 3, tested: 24, correct: 22, model: 'AIMixHub/gemini-3.5-flash' }]);
    });
});
