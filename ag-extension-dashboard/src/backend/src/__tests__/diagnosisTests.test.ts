jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/services/uploadService', () => ({ readStoredUpload: jest.fn().mockResolvedValue(Buffer.from('jpeg')) }));
jest.mock('@/services/plantDiseaseService', () => ({ plantDiseaseService: { analyzeImage: jest.fn() } }));
jest.mock('@/services/access/farmerScope', () => ({ canSeeFarmer: jest.fn() }));

import { query } from '@/services/databaseService';
import { plantDiseaseService } from '@/services/plantDiseaseService';
import { canSeeFarmer } from '@/services/access/farmerScope';
import { matchesLabel, normaliseLabel, topPrediction } from '@/services/diagnosisTests/matching';
import { validationFor, withValidation, MIN_SAMPLES } from '@/services/diagnosisTests/gate';
import { runEvaluation } from '@/services/diagnosisTests/evaluate';
import { addTestImage, TestSetError } from '@/services/diagnosisTests/testSet';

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
    const passing = { label: 'northern leaf blight', samples: MIN_SAMPLES, correct: MIN_SAMPLES };

    it('marks a diagnosis tested only with enough photos, enough of them right', () => {
        expect(validationFor('Northern Leaf Blight', [passing]).status).toBe('tested');
        expect(validationFor('Northern Leaf Blight', [{ ...passing, correct: Math.floor(MIN_SAMPLES / 2) }]).status).toBe('below_threshold');
        expect(validationFor('Northern Leaf Blight', [{ ...passing, samples: 3, correct: 3 }]).status).toBe('below_threshold');
        expect(validationFor('Common rust', [passing]).status).toBe('not_tested');
    });

    it('judges a diagnosis on the most specific matching class, whatever order the rows come in', () => {
        const loose = { label: 'rust', samples: MIN_SAMPLES, correct: MIN_SAMPLES };
        const exact = { label: 'leaf rust', samples: 5, correct: 2 };
        for (const rows of [[loose, exact], [exact, loose]]) {
            expect(validationFor('Leaf Rust', rows)).toEqual({ status: 'below_threshold', samples: 5, accuracy: 0.4 });
        }
    });

    it('adds up classes that name the same problem under two names', () => {
        const half = Math.ceil(MIN_SAMPLES / 2);
        const stripe = { label: 'stripe rust', samples: half, correct: half };
        const yellow = { label: 'yellow rust', samples: String(half) as unknown as number, correct: half };
        for (const rows of [[stripe, yellow], [yellow, stripe]]) {
            expect(validationFor('Yellow Rust (Puccinia striiformis)', rows)).toEqual({ status: 'tested', samples: 2 * half, accuracy: 1 });
        }
    });

    it('sends an untested diagnosis to the officer, however sure the AI is', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });
        const analysis = {
            overallHealth: 'diseased', confidence: 95, reviewStatus: 'ready', nutrientDeficiencies: [], recommendations: [],
            provenance: {} as never,
            diseases: [{ disease: 'Common rust', confidence: 95, reviewStatus: 'ready' } as never],
        };
        const result = await withValidation(analysis as unknown as Parameters<typeof withValidation>[0], 'Maize');
        expect(result.reviewStatus).toBe('needs_expert_review');
        expect(result.validation).toEqual({ status: 'not_tested', samples: 0, accuracy: null });
        expect(mockQuery.mock.calls[0][1]).toEqual(['maize']);
    });
});

describe('a test run', () => {
    it('counts right and wrong answers and records the result per class', async () => {
        (plantDiseaseService.analyzeImage as jest.Mock)
            .mockResolvedValueOnce({ overallHealth: 'diseased', diseases: [{ disease: 'Northern Leaf Blight', confidence: 80 }] })
            .mockResolvedValueOnce({ overallHealth: 'diseased', diseases: [{ disease: 'Gray leaf spot', confidence: 70 }] });
        mockQuery.mockResolvedValue({ rows: [] });
        await runEvaluation('run-1', [
            { id: 'p1', crop: 'maize', label: 'northern leaf blight', storage_key: 'a.jpg' },
            { id: 'p2', crop: 'maize', label: 'northern leaf blight', storage_key: 'b.jpg' },
        ]);
        const results = mockQuery.mock.calls.filter(call => String(call[0]).includes('INSERT INTO diagnosis_eval_results'));
        expect(results.map(call => call[1][4])).toEqual([true, false]);
        const sql = mockQuery.mock.calls.map(call => String(call[0]));
        expect(sql.some(s => s.includes('INSERT INTO diagnosis_class_status'))).toBe(true);
        expect(sql.some(s => s.includes("status = 'finished'"))).toBe(true);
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
