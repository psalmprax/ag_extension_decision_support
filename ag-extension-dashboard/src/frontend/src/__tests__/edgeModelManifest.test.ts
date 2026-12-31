import { createHash, webcrypto } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const ort = vi.hoisted(() => ({
  InferenceSession: { create: vi.fn() },
  Tensor: class {
    constructor(public type: string, public data: Float32Array, public dims: number[]) {}
  },
  env: { wasm: {} },
}));
vi.mock('onnxruntime-web/wasm', () => ort);

import { FIELD_EVALUATION_FLOOR, confidentThreshold, meetsFieldFloor, fetchVerifiedModel, rejectedCandidate, releasedEdgeModels, resetEdgeModelManifest, toProbabilities, type EdgeModelEntry } from '@/services/edgeModelManifest';
import { diagnosePlantOffline, resetEdgeModel } from '@/services/edgePlantVisionClassifier';

const LABELS = ['cassava___mosaic', 'corn___rust', 'corn___healthy'];
const passing: EdgeModelEntry = {
  file: 'plant-disease.onnx',
  sha256: '9372c470eeadd5ecd9c3c74c2b3cb633f8e2f2fad799250a0f70d652b6b825e4',
  name: 'mobilenetv3_small_100, field photos test',
  labels: LABELS,
  output: 'probabilities',
  inputSize: 224,
  fieldEvaluation: { dataset: 'plantdoc test split', images: 400, top1Accuracy: 0.62, top3Accuracy: 0.84, cropTop1Accuracy: 0.91, evaluatedOn: '2026-11-24' },
};
const withEvaluation = (changes: Partial<NonNullable<EdgeModelEntry['fieldEvaluation']>>): EdgeModelEntry => ({
  ...passing,
  fieldEvaluation: { ...passing.fieldEvaluation!, ...changes },
});

function serveManifest(models: EdgeModelEntry[]) {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('manifest.json')
    ? { ok: true, json: () => Promise.resolve({ models }) }
    : new Response('model')));
}

// jsdom canvases have no pixels: paint a green leaf with a rust-brown half.
const originalGetContext = HTMLCanvasElement.prototype.getContext;
function leafCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  return canvas;
}

beforeEach(() => {
  resetEdgeModelManifest();
  resetEdgeModel();
  ort.InferenceSession.create.mockReset();
  HTMLCanvasElement.prototype.getContext = function getContext() {
    const width = this.width;
    const height = this.height;
    return {
      drawImage: () => undefined,
      getImageData: () => {
        const data = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < width * height; i++) {
          const rust = i % width >= width / 2;
          data.set(rust ? [150, 70, 25, 255] : [40, 140, 40, 255], i * 4);
        }
        return { data, width, height };
      },
    } as unknown as CanvasRenderingContext2D;
  } as typeof HTMLCanvasElement.prototype.getContext;
});

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  vi.unstubAllGlobals();
});

describe('which on-device models may run', () => {
  it('needs an evaluation on enough field photos that meets the acceptance gate', () => {
    expect(FIELD_EVALUATION_FLOOR).toEqual({ images: 300, top3Accuracy: 0.7, cropTop1Accuracy: 0.6 });
    expect(meetsFieldFloor(passing)).toBe(true);
    expect(meetsFieldFloor({ ...passing, fieldEvaluation: undefined })).toBe(false);
    expect(meetsFieldFloor(withEvaluation({ images: 299 }))).toBe(false);
    expect(meetsFieldFloor(withEvaluation({ top3Accuracy: 0.69 }))).toBe(false);
    expect(meetsFieldFloor(withEvaluation({ cropTop1Accuracy: 0.59 }))).toBe(false);
  });

  it('never runs a smoke run of the training script', () => {
    expect(meetsFieldFloor(withEvaluation({ smoke: true }))).toBe(false);
  });

  it('names the latest trained model that failed field testing, so the app can say why none runs', async () => {
    const failed = { name: 'mobilenetv3_small_100, field photos', fieldEvaluation: { ...passing.fieldEvaluation!, top3Accuracy: 0.4 } };
    const serve = (body: unknown) => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(body) }));
    serve({ models: [], lastCandidate: failed });
    expect(await rejectedCandidate()).toEqual(failed);
    expect(await releasedEdgeModels()).toEqual([]);
    resetEdgeModelManifest();
    serve({ models: [], lastCandidate: { ...failed, fieldEvaluation: { ...failed.fieldEvaluation, smoke: true } } });
    expect(await rejectedCandidate()).toBeNull();
    resetEdgeModelManifest();
    serve({ models: [passing], lastCandidate: { name: passing.name, fieldEvaluation: passing.fieldEvaluation } });
    expect(await rejectedCandidate()).toBeNull();
  });

  it('runs none when the manifest cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await releasedEdgeModels()).toEqual([]);
  });

  it('versions model downloads by verified bytes and rejects missing digests without a network call', async () => {
    const retrained = { ...passing, fieldEvaluation: { ...passing.fieldEvaluation!, top1Accuracy: 0.63 } };
    const newBytes = 'updated model';
    const newSha256 = createHash('sha256').update(newBytes).digest('hex');
    vi.stubGlobal('crypto', webcrypto);
    const fetchModel = vi.fn(async () => new Response('model'));
    vi.stubGlobal('fetch', fetchModel);

    await fetchVerifiedModel(passing);
    await fetchVerifiedModel(retrained);
    expect(fetchModel).toHaveBeenNthCalledWith(1, '/models/plant-disease.onnx?v=9372c470eeadd5ec', expect.anything());
    expect(fetchModel).toHaveBeenNthCalledWith(2, '/models/plant-disease.onnx?v=9372c470eeadd5ec', expect.anything());

    fetchModel.mockResolvedValueOnce(new Response(newBytes));
    await fetchVerifiedModel({ ...passing, sha256: newSha256 });
    expect(fetchModel).toHaveBeenNthCalledWith(3, `/models/plant-disease.onnx?v=${newSha256.slice(0, 16)}`, expect.anything());
    await expect(fetchVerifiedModel({ ...passing, sha256: undefined })).rejects.toThrow('integrity unavailable');
    await expect(fetchVerifiedModel({ ...passing, sha256: 'not-a-digest' })).rejects.toThrow('integrity unavailable');
    expect(fetchModel).toHaveBeenCalledTimes(3);
  });

  it('turns logits into probabilities and leaves probabilities alone', () => {
    const fromLogits = toProbabilities(new Float32Array([2, 0, 0]), 'logits');
    expect(fromLogits.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    expect(fromLogits[0]).toBeGreaterThan(0.7);
    expect(toProbabilities(new Float32Array([0.2, 0.8]), 'probabilities')[1]).toBeCloseTo(0.8, 6);
  });
});

describe('an offline photo check', () => {
  it('stays the colour check while no model has passed, and loads no model file', async () => {
    serveManifest([withEvaluation({ top3Accuracy: 0.4 })]);
    const result = await diagnosePlantOffline(leafCanvas(), 'Maize');
    expect(result.origin).toBe('heuristic');
    expect(result.heuristicDisclaimer).toMatch(/Colour check only, not a diagnosis/);
    expect(ort.InferenceSession.create).not.toHaveBeenCalled();
  });

  it("uses a released model's answer and says how it did on field photos", async () => {
    serveManifest([passing]);
    ort.InferenceSession.create.mockResolvedValue({
      inputNames: ['input'],
      run: vi.fn().mockResolvedValue({ probabilities: { data: new Float32Array([0.05, 0.9, 0.05]) } }),
    });
    const result = await diagnosePlantOffline(leafCanvas(), 'Maize');
    expect(ort.InferenceSession.create).toHaveBeenCalledWith(expect.any(ArrayBuffer), expect.anything());
    expect(fetch).toHaveBeenCalledWith('/models/plant-disease.onnx?v=9372c470eeadd5ec', expect.anything());
    expect(result.origin).toBe('onnx');
    // Maize "rust" may be common or southern rust, so it is not named as either.
    expect(result.primaryDiagnosis.condition).toBe('Maize rust');
    expect(result.primaryDiagnosis.severity).toBe('not_assessed');
    // Maize was named, so only maize labels are ranked.
    expect(result.alternatives.map(a => a.condition)).toEqual(['Healthy maize leaf']);
    expect(result.heuristicDisclaimer).toMatch(/top three for 84% of 400 field photos, and first for 62%/);
    // Treatment stays withheld until an expert confirms.
    expect(result.primaryDiagnosis.chemicalIntervention).toMatch(/withheld/);
  });

  function serveModelAnswer(model: EdgeModelEntry, probabilities: number[]) {
    serveManifest([model]);
    ort.InferenceSession.create.mockResolvedValue({
      inputNames: ['input'],
      run: vi.fn().mockResolvedValue({ probabilities: { data: new Float32Array(probabilities) } }),
    });
  }
  const calibrated: EdgeModelEntry = {
    ...passing,
    calibration: { basis: 'published test splits', target: 0.9, confidentAt: 0.8, points: [], cropsMeetingTarget: ['corn'], crops: { corn: { images: 100, imagesAtConfidentAt: 40, top1AccuracyAtConfidentAt: 0.95 } } },
  };

  it('says an answer is sure enough to skip the online check only from the calibrated confidence', async () => {
    serveModelAnswer(calibrated, [0.05, 0.85, 0.1]);
    expect((await diagnosePlantOffline(leafCanvas(), 'Maize')).confidentEnough).toBe(true);
    resetEdgeModelManifest();
    resetEdgeModel();
    serveModelAnswer(calibrated, [0.05, 0.7, 0.25]);
    const unsure = await diagnosePlantOffline(leafCanvas(), 'Maize');
    expect(unsure.origin).toBe('onnx');
    expect(unsure.confidentEnough).toBe(false);
  });

  it('is never sure when no crop is named: a crop the model never saw can still get a confident answer', async () => {
    serveModelAnswer(calibrated, [0.05, 0.9, 0.05]);
    const result = await diagnosePlantOffline(leafCanvas());
    expect(result.origin).toBe('onnx');
    expect(result.confidentEnough).toBe(false);
  });

  it("is sure only for crops whose own test photos met the target, when the manifest lists them", async () => {
    serveModelAnswer({ ...calibrated, calibration: { ...calibrated.calibration!, cropsMeetingTarget: ['cassava'] } }, [0.05, 0.9, 0.05]);
    expect((await diagnosePlantOffline(leafCanvas(), 'Maize')).confidentEnough).toBe(false);
    resetEdgeModelManifest();
    resetEdgeModel();
    serveModelAnswer({ ...calibrated, calibration: { ...calibrated.calibration!, cropsMeetingTarget: ['corn'] } }, [0.05, 0.9, 0.05]);
    expect((await diagnosePlantOffline(leafCanvas(), 'Maize')).confidentEnough).toBe(true);
  });

  it('does not trust an unlisted crop or mismatched model bytes', async () => {
    serveModelAnswer({ ...calibrated, calibration: { ...calibrated.calibration!, cropsMeetingTarget: undefined } }, [0.05, 0.9, 0.05]);
    expect((await diagnosePlantOffline(leafCanvas(), 'Maize')).confidentEnough).toBe(false);
    resetEdgeModelManifest();
    resetEdgeModel();
    ort.InferenceSession.create.mockClear();
    serveModelAnswer({ ...passing, sha256: '0'.repeat(64) }, [0.05, 0.9, 0.05]);
    expect((await diagnosePlantOffline(leafCanvas(), 'Maize')).origin).toBe('heuristic');
    expect(ort.InferenceSession.create).not.toHaveBeenCalled();
  });

  it('rejects malformed or mismatched classifier output', async () => {
    serveModelAnswer(passing, [0.01, 0.98]);
    expect((await diagnosePlantOffline(leafCanvas(), 'Maize')).origin).toBe('heuristic');
  });

  it('is never sure without a calibration in the manifest', async () => {
    serveModelAnswer(passing, [0.01, 0.98, 0.01]);
    expect((await diagnosePlantOffline(leafCanvas(), 'Maize')).confidentEnough).toBe(false);
  });

  it("ranks only the named crop's labels, and is not sure when that changed the model's first answer", async () => {
    serveModelAnswer(calibrated, [0.1, 0.85, 0.05]);
    const asCassava = await diagnosePlantOffline(leafCanvas(), 'cassava');
    // Only cassava labels count, and cassava mosaic at 10% is too unsure to show.
    expect(asCassava.origin).toBe('heuristic');
    expect(asCassava.heuristicDisclaimer).toMatch(/not sure enough/);
  });

  it('runs the colour check and says why when the named crop is not one the model knows', async () => {
    serveModelAnswer(calibrated, [0.05, 0.9, 0.05]);
    const result = await diagnosePlantOffline(leafCanvas(), 'Rice');
    expect(result.origin).toBe('heuristic');
    expect(result.cropNotCovered).toBe(true);
    expect(result.heuristicDisclaimer).toMatch(/not trained on this crop/);
  });

  it('ranks every crop when none is named, naming known conditions by their full name', async () => {
    serveModelAnswer(calibrated, [0.3, 0.6, 0.1]);
    const result = await diagnosePlantOffline(leafCanvas());
    expect([result.primaryDiagnosis, ...result.alternatives].map(c => c.condition))
      .toEqual(['Maize rust', 'Cassava Mosaic Disease (CMD)', 'Healthy maize leaf']);
  });

  it('reports a healthy leaf as healthy rather than as a disease', async () => {
    serveModelAnswer(calibrated, [0.02, 0.08, 0.9]);
    const result = await diagnosePlantOffline(leafCanvas(), 'Maize');
    expect(result.primaryDiagnosis.healthy).toBe(true);
    expect(result.primaryDiagnosis.condition).toBe('Healthy maize leaf');
  });
});

describe('confidentThreshold', () => {
  const withCalibration = (confidentAt: number | null, target = 0.9, images = 400): EdgeModelEntry => ({
    ...passing,
    fieldEvaluation: { ...passing.fieldEvaluation!, images },
    calibration: { basis: 'published test splits', target, confidentAt, points: [] },
  });

  it("reads the manifest's calibrated confidence", () => {
    expect(confidentThreshold(withCalibration(0.75))).toBe(0.75);
  });

  it('gives none without a calibration, a target below 90%, or too few test photos', () => {
    expect(confidentThreshold(passing)).toBeNull();
    expect(confidentThreshold(withCalibration(null))).toBeNull();
    expect(confidentThreshold(withCalibration(0.75, 0.8))).toBeNull();
    expect(confidentThreshold(withCalibration(0.75, 0.9, 120))).toBeNull();
  });

  it('never goes below one in two, whatever the manifest says', () => {
    expect(confidentThreshold(withCalibration(0.2))).toBe(0.5);
  });
});

