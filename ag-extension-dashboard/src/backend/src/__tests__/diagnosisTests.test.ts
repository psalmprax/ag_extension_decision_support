jest.mock('@/services/databaseService', () => {
    // Work inside a transaction goes to the same query mock, so tests see every statement in order.
    const query = jest.fn();
    return { query, withTransaction: jest.fn(async (work: (client: { query: typeof query }) => unknown) => work({ query })) };
});
jest.mock('@/services/uploadService', () => ({ readStoredUpload: jest.fn().mockResolvedValue(Buffer.from('jpeg')) }));
jest.mock('@/services/plantDiseaseService', () => ({ plantDiseaseService: { analyzeImage: jest.fn() } }));
jest.mock('@/services/access/farmerScope', () => ({ canSeeFarmer: jest.fn() }));

import { createHash } from 'crypto';
import { query, withTransaction } from '@/services/databaseService';
import { readStoredUpload } from '@/services/uploadService';
import { plantDiseaseService, type DiagnosticProvenance, type PlantImageAnalysis } from '@/services/plantDiseaseService';
import { canSeeFarmer } from '@/services/access/farmerScope';
import { matchesLabel, normaliseLabel, topPrediction } from '@/services/diagnosisTests/matching';
import { modelIdentity, validationFor, wilsonLowerBound, withValidation, MIN_SAMPLES, MIN_ACCURACY, MIN_DISTINCT_FARMS, MIN_WILSON_LOWER_BOUND } from '@/services/diagnosisTests/gate';
import { manifestDigest, measuredModel, runEvaluation, startEvaluation, governedRunReport } from '@/services/diagnosisTests/evaluate';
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
    const farms = Math.max(20,MIN_DISTINCT_FARMS);
    const passing = { label: 'northern leaf blight', samples: Math.max(MIN_SAMPLES,farms), correct: Math.max(MIN_SAMPLES,farms), distinct_farmers: farms, correct_farms: farms };

    it('marks a diagnosis tested only with enough photos, enough of them right', () => {
        expect(validationFor('Northern Leaf Blight', [passing]).status).toBe('tested');
        expect(validationFor('Northern Leaf Blight', [{ ...passing, correct: Math.floor(MIN_SAMPLES / 2) }]).status).toBe('below_threshold');
        expect(validationFor('Northern Leaf Blight', [{ ...passing, samples: 3, correct: 3 }]).status).toBe('below_threshold');
        expect(validationFor('Common rust', [passing]).status).toBe('not_tested');
    });

    it('judges a diagnosis on the most specific matching class, whatever order the rows come in', () => {
        const loose = { label: 'rust', samples: MIN_SAMPLES, correct: MIN_SAMPLES, distinct_farmers: MIN_DISTINCT_FARMS };
        const exact = { label: 'leaf rust', samples: 5, correct: 2, distinct_farmers: MIN_DISTINCT_FARMS };
        for (const rows of [[loose, exact], [exact, loose]]) {
            expect(validationFor('Leaf Rust', rows)).toMatchObject({
                status: 'below_threshold', samples: 5, accuracy: 0.4, distinctFarms: MIN_DISTINCT_FARMS,
            });
        }
    });

    it('adds up classes that name the same problem under two names', () => {
        const half = Math.ceil(MIN_SAMPLES / 2);
        const stripe = { label: 'stripe rust', samples: half, correct: half, distinct_farmers: farms, correct_farms: farms };
        const yellow = { label: 'yellow rust', samples: half, correct: half, distinct_farmers: farms, correct_farms: farms };
        for (const rows of [[stripe, yellow], [yellow, stripe]]) {
            expect(validationFor('Yellow Rust (Puccinia striiformis)', rows)).toMatchObject({
                status: 'tested', samples: 2 * half, accuracy: 1,
                distinctFarms: farms,
            });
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

    it('sends an untested diagnosis to the officer, however sure the AI is', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });
        const result = await withValidation(rustAnalysis({ provider: 'AIMixHub', model: 'gemini-3.5-flash' }), 'Maize');
        expect(result.reviewStatus).toBe('needs_expert_review');
        expect(result.validation).toEqual({
            status: 'not_tested', samples: 0, accuracy: null, wilsonLowerBound: null, distinctFarms: 0,
        });
    });

    it('withholds a perfect score when all samples come from too few farms', () => {
        const result = validationFor('Northern Leaf Blight', [{
            label: 'northern leaf blight', samples: MIN_SAMPLES, correct: MIN_SAMPLES,
            distinct_farmers: MIN_DISTINCT_FARMS - 1,
        }]);
        expect(result.status).toBe('below_threshold');
    });

    it('requires a strong confidence lower bound, not only point accuracy', () => {
        expect(wilsonLowerBound(50, 50)).not.toBeNull();
        expect(wilsonLowerBound(0, 50)).toBe(0);
        const result = validationFor('Northern Leaf Blight', [{
            label: 'northern leaf blight', samples: MIN_SAMPLES, correct: Math.ceil(MIN_SAMPLES * MIN_ACCURACY),
            distinct_farmers: farms, correct_farms: farms,
        }]);
        expect(result.wilsonLowerBound).not.toBeNull();
        expect(result.wilsonLowerBound!).toBeGreaterThanOrEqual(MIN_WILSON_LOWER_BOUND);
    });

    it('judges a diagnosis only on test results from the model that gave it', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ ...passing, label: 'common rust' }] });
        const result = await withValidation(rustAnalysis({ provider: 'AIMixHub', model: 'gemini-3.5-flash' }), 'Maize');

        const [sql, params] = mockQuery.mock.calls[0];
        expect(String(sql)).toContain('diagnosis_governed_class_status');
        expect(String(sql)).toContain('r.model=$2');
        expect(String(sql)).toContain('r.manifest_hash IS NOT NULL');
        expect(params).toEqual(['maize', 'AIMixHub/gemini-3.5-flash']);
        expect(result.validation?.status).toBe('tested');
    });

    it('does not certify many correlated photos or old metrics with no independent farm evidence', () => {
        expect(validationFor('Northern Leaf Blight',[{...passing,distinct_farmers:farms,correct_farms:1}]).status).toBe('below_threshold');
        expect(validationFor('Northern Leaf Blight',[{label:passing.label,samples:passing.samples,correct:passing.correct,distinct_farmers:farms}]).status).toBe('below_threshold');
    });

    it('does not validate a response with an unidentified provider even if a model name is present', async () => {
        const result = await withValidation(rustAnalysis({ provider: null, model: 'gemini-3.5-flash' }), 'Maize');
        expect(mockQuery).not.toHaveBeenCalled();
        expect(result.validation?.status).toBe('not_tested');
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

describe('a governed test run', () => {
    const answeredBy={provider:'AIMixHub',model:'gemini-3.5-flash'};
    const original=process.env.DIAGNOSIS_EXTERNAL_EVALUATION_VERIFIED;
    const bufferFor=(key:string)=>Buffer.from(key);
    const photos=['a.jpg','b.jpg'].map((key,ordinal)=>({
        asset_id:`asset-${ordinal}`,ordinal,crop:'maize',label:'northern leaf blight',
        content_hash:createHash('sha256').update(bufferFor(key)).digest('hex'),
    }));
    const rows=photos.map(p=>({...p,total:photos.length,manifest_hash:manifestDigest(photos)}));
    beforeEach(()=>{
        process.env.DIAGNOSIS_EXTERNAL_EVALUATION_VERIFIED='true';
        jest.mocked(readStoredUpload).mockImplementation(async key=>bufferFor(key));
        jest.mocked(plantDiseaseService.analyzeImage).mockReset();
        mockQuery.mockImplementation(async(sql:string,params?:unknown[])=>{
            if(sql.includes('SELECT m.asset_id,m.ordinal')) return {rows,rowCount:rows.length};
            if(sql.includes('SELECT e.image_id,e.storage_key')) {
                const ordinal=Number(String(params?.[1]).split('-').at(-1));
                return {rows:[{image_id:`p${ordinal}`,storage_key:ordinal===0?'a.jpg':'b.jpg'}],rowCount:1};
            }
            return {rows:[],rowCount:1};
        });
    });
    afterEach(()=>{
        if(original===undefined) delete process.env.DIAGNOSIS_EXTERNAL_EVALUATION_VERIFIED;
        else process.env.DIAGNOSIS_EXTERNAL_EVALUATION_VERIFIED=original;
    });

    it('records right and wrong answers and the actual model for every frozen member', async()=>{
        (plantDiseaseService.analyzeImage as jest.Mock)
            .mockResolvedValueOnce({overallHealth:'diseased',diseases:[{disease:'Northern Leaf Blight',confidence:80}],provenance:answeredBy})
            .mockResolvedValueOnce({overallHealth:'diseased',diseases:[{disease:'Gray leaf spot',confidence:70}],provenance:answeredBy});
        await runEvaluation('run-1');
        const results=mockQuery.mock.calls.filter(call=>String(call[0]).includes('INSERT INTO diagnosis_eval_results'));
        expect(results.map(call=>call[1][4])).toEqual([true,false]);
        expect(results.map(call=>call[1][5])).toEqual(['AIMixHub/gemini-3.5-flash','AIMixHub/gemini-3.5-flash']);
        const finished=mockQuery.mock.calls.find(call=>String(call[0]).includes("status='finished'"));
        expect(finished?.[1]).toEqual(['run-1','AIMixHub/gemini-3.5-flash']);
        expect(withTransaction).toHaveBeenCalledTimes(2);
        expect(mockQuery.mock.calls.some(call=>String(call[0]).includes('DELETE FROM diagnosis_class_status'))).toBe(false);
    });

    it('records mixed providers without letting the run vouch for a single model', async()=>{
        (plantDiseaseService.analyzeImage as jest.Mock)
            .mockResolvedValueOnce({overallHealth:'diseased',diseases:[{disease:'Northern Leaf Blight',confidence:80}],provenance:answeredBy})
            .mockResolvedValueOnce({overallHealth:'diseased',diseases:[{disease:'Northern Leaf Blight',confidence:60}],provenance:{provider:'OpenRouter',model:'llava'}});
        await runEvaluation('run-2');
        const results=mockQuery.mock.calls.filter(call=>String(call[0]).includes('INSERT INTO diagnosis_eval_results'));
        expect(results.map(call=>call[1][5])).toEqual(['AIMixHub/gemini-3.5-flash','OpenRouter/llava']);
        expect(mockQuery.mock.calls.find(call=>String(call[0]).includes("status='finished'"))?.[1]).toEqual(['run-2','more than one model']);
    });

    it('fails the whole run without dispatch if the manifest is incomplete',async()=>{
        mockQuery.mockResolvedValueOnce({rows:rows.slice(0,1)});
        await runEvaluation('run-3');
        expect(plantDiseaseService.analyzeImage).not.toHaveBeenCalled();
        expect(mockQuery.mock.calls.some(call=>String(call[0]).includes("status='failed'"))).toBe(true);
    });

    it('refuses dispatch when bytes do not match the reviewed content hash',async()=>{
        jest.mocked(readStoredUpload).mockResolvedValueOnce(Buffer.from('tampered'));
        await runEvaluation('run-4');
        expect(plantDiseaseService.analyzeImage).not.toHaveBeenCalled();
        expect(mockQuery.mock.calls.some(call=>String(call[0]).includes("status='failed'"))).toBe(true);
    });

    it('rechecks eligibility after reading the bytes and refuses revoked consent before dispatch',async()=>{
        mockQuery.mockResolvedValueOnce({rows})
            .mockResolvedValueOnce({rows:[{image_id:'p0',storage_key:'a.jpg'}]})
            .mockResolvedValueOnce({rows:[]});
        await runEvaluation('run-5');
        expect(plantDiseaseService.analyzeImage).not.toHaveBeenCalled();
        expect(mockQuery.mock.calls.some(call=>String(call[0]).includes("status='failed'"))).toBe(true);
    });

    it('refuses to start external evaluation without verified processor configuration',async()=>{
        delete process.env.DIAGNOSIS_EXTERNAL_EVALUATION_VERIFIED;
        await expect(startEvaluation('admin')).rejects.toMatchObject({status:503,message:expect.stringContaining('is not available')});
        expect(mockQuery).not.toHaveBeenCalled();
    });

    it('vouches for no model when its photos were answered by more than one, or an unnamed one',()=>{
        expect(measuredModel(['AIMixHub/gemini-3.5-flash','AIMixHub/gemini-3.5-flash'])).toBe('AIMixHub/gemini-3.5-flash');
        expect(measuredModel(['AIMixHub/gemini-3.5-flash','OpenRouter/llava'])).toBe('more than one model');
        expect(measuredModel(['AIMixHub/gemini-3.5-flash',null])).toBe('unnamed model');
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
        mockQuery.mockResolvedValueOnce({ rows: [{ crop: 'maize', label: 'common rust', photos: '24', field_confirmed: '3', samples: 24, correct: 22, distinct_farmers: 6 }] });
        const rows = await listClasses();
        const sql = String(mockQuery.mock.calls[0][0]);
        expect(sql).toContain('JOIN diagnosis_governed_class_status s');
        expect(sql).toContain('r.manifest_hash IS NOT NULL');
        expect(rows).toEqual([{ crop: 'maize', label: 'common rust', photos: 24, fieldConfirmed: 3, tested: 24, correct: 22, independentFarms: 6 }]);
    });
});

describe('governed evaluation report',()=>{
    const runId='11111111-1111-4111-8111-111111111111';
    it('distinguishes historical results from current evidence and returns no invalid class metrics',async()=>{
        mockQuery.mockResolvedValueOnce({rows:[]})
            .mockResolvedValueOnce({rows:[{id:runId,currently_valid:false,model:'fixture/model',total:10,done:10,correct:10}]})
            .mockResolvedValueOnce({rows:[]});
        await expect(governedRunReport(runId)).resolves.toMatchObject({run:{currently_valid:false,total:10},classes:[]});
        expect(mockQuery.mock.calls[1][0]).toContain('diagnosis_valid_governed_runs');
        expect(mockQuery.mock.calls[2][0]).toContain('diagnosis_governed_class_status');
    });
    it('rejects invalid run identities before querying',async()=>{
        await expect(governedRunReport('not-an-id')).rejects.toMatchObject({status:404});
        expect(mockQuery).not.toHaveBeenCalled();
    });
});
