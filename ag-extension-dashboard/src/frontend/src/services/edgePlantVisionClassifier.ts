/**
 * On-device plant photo check, for when there is no connection.
 *
 *  1) A colour and spot check (HSV + LAB chromaticity, NGRDI, Sobel texture, lesion shape) finds
 *     the leaf, marks discoloured areas and suggests what they may be. It is labelled
 *     `heuristic`, always needs confirming, and never gives treatment advice.
 *  2) A disease classifier runs only when /models/manifest.json lists one that passed an
 *     evaluation on field photos (see edgeModelManifest.ts). Until one is installed, every
 *     offline result is the colour check, and the photo can be queued for the cloud analysis.
 *     When a crop is named and the model's answer is as sure as the manifest's calibration says is
 *     right at least nine times in ten for that crop (confidentEnough), the photo check can skip
 *     the online model.
 */

import { confidentThreshold, cropMaySkipOnlineCheck, fetchVerifiedModel, releasedEdgeModels, toProbabilities, type EdgeModelEntry } from './edgeModelManifest';
import { LABEL_CONDITIONS, cropDisplayName, cropOfLabel, isHealthyLabel, labelDisplayName, matchCrop, modelCrops } from './edgeModelLabels';

export interface EdgeVisualMetrics {
  greenCanopyIndex: number;
  chlorosisRatio: number;
  necrosisRatio: number;
  rustPustuleRatio: number;
  mottlingVariance: number;
  lesionCoveragePct: number;
  // v2 metrics
  excessGreen: number;
  ngrdi: number;
  textureVariance: number;
  brownSpotRatio: number;
  yellowHaloRatio: number;
  edgeDensity: number;
}

export interface EdgeDiagnosisCandidate {
  condition: string;
  scientificName: string;
  crop: string;
  confidence: number;
  /** How far the damage has gone. A disease model names the disease only, so its answers are not_assessed. */
  severity: 'mild' | 'moderate' | 'severe' | 'not_assessed';
  symptoms: string[];
  culturalControl: string[];
  biologicalControl: string[];
  chemicalIntervention: string;
  /** The model output this came from, e.g. "bean___rust"; absent for the colour check. */
  modelLabel?: string;
  /** True when the model says the leaf shows no disease. */
  healthy?: boolean;
}

export type InferenceOrigin = 'onnx' | 'heuristic';

export interface DetectedBoundingBox {
  id: string;
  box: [number, number, number, number]; // [ymin, xmin, ymax, xmax] normalized 0..1
  label: 'crop_leaf' | 'foliar_lesion' | 'pest_damage' | 'non_plant_background';
  confidence: number;
  color: string;
}

export interface TwoStagePipelineResult {
  stage1Detector: {
    /** The colour check finds the leaf; no detection model runs. */
    model: 'heuristic-saliency';
    detectedLeaf: boolean;
    boxes: DetectedBoundingBox[];
    rejectionReason?: string;
  };
  stage2Classifier: {
    /** The released model's name, 'heuristic-v2' for the colour check, or 'none' when the photo was rejected. */
    model: string;
    primaryCondition: string;
    confidence: number;
  };
}

export interface OfflineDiagnosisResult {
  isOfflineInference: true;
  origin: InferenceOrigin;
  modelVersion?: string;
  heuristicDisclaimer: string;
  primaryDiagnosis: EdgeDiagnosisCandidate;
  alternatives: EdgeDiagnosisCandidate[];
  metrics: EdgeVisualMetrics;
  twoStage?: TwoStagePipelineResult;
  isRejectedNonFoliage?: boolean;
  rejectionMessage?: string;
  /**
   * The model's top answer is at least as sure as the confidence at which, on its published test
   * photos, answers were right at least nine times in ten. Never true for the colour check.
   */
  confidentEnough?: boolean;
  /** A crop was named and the released model was not trained on it, so the colour check ran. */
  cropNotCovered?: boolean;
  analyzedAt: string;
}

// Field-safety gate: heuristic results and low-confidence or >=moderate cases
// must be confirmed by cloud verification or an officer before chemical advice
// is acted on. Centralizes the rule so UI modals and services cannot drift.
export const EDGE_CONFIRM_CONFIDENCE_THRESHOLD = 0.8;

export function shouldConfirmEdgeDiagnosis(
  origin: InferenceOrigin,
  confidence: number,
  severity: EdgeDiagnosisCandidate['severity'],
): boolean {
  if (origin === 'heuristic') return true;
  if (confidence < EDGE_CONFIRM_CONFIDENCE_THRESHOLD) return true;
  return severity !== 'mild';
}

// ── Released on-device model (lazy, loaded once) ───────────────────────────
type OrtSession = { inputNames?: string[]; run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array }>> };
type OrtModule = {
  InferenceSession: { create: (path: ArrayBuffer, opts: unknown) => Promise<OrtSession> };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
  env: { wasm: Record<string, unknown> };
};

async function getOrtModule(): Promise<OrtModule | null> {
  try {
    if (typeof window !== 'undefined' && (window as unknown as { ort?: OrtModule }).ort) {
      return (window as unknown as { ort: OrtModule }).ort;
    }
    return (await import('onnxruntime-web/wasm')) as unknown as OrtModule;
  } catch (error) {
    console.warn('ONNX Runtime could not load; using the colour check.', error);
    return null;
  }
}

function configureOrtWasm(ort: OrtModule) {
  if (ort.env?.wasm) {
    (ort.env.wasm as Record<string, unknown>).numThreads = 1;
    (ort.env.wasm as Record<string, unknown>).simd = true;
    // Self-hosted runtime binaries (copied to /models/ort/ at build time by the
    // selfHostOnnxRuntime vite plugin) — same-origin, CSP-compatible, no CDN.
    (ort.env.wasm as Record<string, unknown>).wasmPaths = '/models/ort/';
  }
}

type LoadedModel = { session: OrtSession; ort: OrtModule; model: EdgeModelEntry };
let loadedModel: Promise<LoadedModel | null> | null = null;

/** The first model in the manifest that passed the field evaluation; null when there is none. */
function loadReleasedModel(): Promise<LoadedModel | null> {
  loadedModel ??= (async () => {
    const [model] = await releasedEdgeModels();
    if (!model) return null;
    const ort = await getOrtModule();
    if (!ort) return null;
    configureOrtWasm(ort);
    try {
      const session = await ort.InferenceSession.create(await fetchVerifiedModel(model), { executionProviders: ['wasm'], graphOptimizationLevel: 'basic' });
      return { session, ort, model };
    } catch (error) {
      console.warn(`On-device model ${model.file} could not load; using the colour check.`, error);
      return null;
    }
  })();
  return loadedModel;
}

/** For tests: forget the loaded model so the next photo reads the manifest again. */
export function resetEdgeModel(): void {
  loadedModel = null;
}

// ImageNet normalisation, which the training script uses too
const IMAGENET_MEAN = [0.485, 0.456, 0.406];
const IMAGENET_STD = [0.229, 0.224, 0.225];

function canvasToNchwTensor(canvas: HTMLCanvasElement, ort: OrtModule, targetWidth = 224, targetHeight = 224): unknown {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no ctx');
  let src: HTMLCanvasElement = canvas;
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    const tmp = document.createElement('canvas');
    tmp.width = targetWidth;
    tmp.height = targetHeight;
    const tctx = tmp.getContext('2d')!;
    tctx.drawImage(canvas, 0, 0, targetWidth, targetHeight);
    src = tmp;
  }
  const sctx = src.getContext('2d', { willReadFrequently: true })!;
  const { data } = sctx.getImageData(0, 0, targetWidth, targetHeight);
  const floatData = new Float32Array(1 * 3 * targetWidth * targetHeight);
  const plane = targetWidth * targetHeight;
  for (let i = 0; i < plane; i++) {
    const r = data[i * 4] / 255;
    const g = data[i * 4 + 1] / 255;
    const b = data[i * 4 + 2] / 255;
    floatData[i] = (r - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
    floatData[plane + i] = (g - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
    floatData[plane * 2 + i] = (b - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
  }
  return new ort.Tensor('float32', floatData, [1, 3, targetWidth, targetHeight]);
}

function findConditionRule(condition: string) {
  return KNOWN_CONDITIONS.find(kn => kn.condition === condition);
}

/**
 * One model output as a candidate. A label that matches a known condition (same crop, same
 * disease; see LABEL_CONDITIONS) carries that condition's name and symptoms; any other label
 * is shown by its own name. Either way the treatment advice is withheld later.
 */
function labelCandidate(label: string, probability: number): EdgeDiagnosisCandidate {
  const known = LABEL_CONDITIONS[label] ? findConditionRule(LABEL_CONDITIONS[label]) : undefined;
  return {
    condition: known?.condition ?? labelDisplayName(label),
    scientificName: known?.scientificName ?? '',
    crop: known?.crop ?? cropDisplayName(cropOfLabel(label)),
    confidence: probability,
    severity: 'not_assessed',
    symptoms: known?.symptoms ?? [],
    culturalControl: known?.culturalControl ?? [],
    biologicalControl: known?.biologicalControl ?? [],
    chemicalIntervention: known?.chemicalIntervention ?? '',
    modelLabel: label,
    healthy: isHealthyLabel(label),
  };
}

interface ModelAnswer {
  candidates: EdgeDiagnosisCandidate[];
  model: EdgeModelEntry;
  confidentEnough: boolean;
}

/** Runs the released model on the photo; null when there is none or it cannot run. */
async function runReleasedModel(canvas: HTMLCanvasElement, cropHint?: string): Promise<ModelAnswer | 'crop-not-covered' | null> {
  const loaded = await loadReleasedModel();
  if (!loaded) return null;
  const { session, ort, model } = loaded;
  const crop = matchCrop(cropHint, modelCrops(model.labels));
  // A named crop the model never saw: its answer would be about some other crop.
  if (cropHint?.trim() && !crop) return 'crop-not-covered';
  try {
    const tensor = canvasToNchwTensor(canvas, ort, model.inputSize, model.inputSize);
    const results = await session.run({ [session.inputNames?.[0] ?? 'input']: tensor });
    const output = Object.values(results)[0];
    if (!output?.data) return null;
    return rankModelOutput(toProbabilities(output.data, model.output), model, crop);
  } catch (error) {
    console.warn('On-device model failed on this photo; using the colour check.', error);
    return null;
  }
}

/**
 * The top answer and up to two alternatives. When the person named a crop, only that crop's
 * labels are ranked; probabilities are shown as the model gave them, not rescaled.
 */
export function rankModelOutput(probabilities: number[], model: EdgeModelEntry, crop: string | null): ModelAnswer | null {
  if (probabilities.length !== model.labels.length || probabilities.some(p => !Number.isFinite(p) || p < 0 || p > 1)
    || Math.abs(probabilities.reduce((sum, p) => sum + p, 0) - 1) > 0.01) return null;
  const ranked = probabilities.map((p, i) => ({ p, label: model.labels[i] ?? `class_${i}` })).sort((a, b) => b.p - a.p);
  const shown = crop ? ranked.filter(r => cropOfLabel(r.label) === crop) : ranked;
  if (shown.length === 0) return null;
  const [top, ...rest] = shown;
  const alternatives = rest.slice(0, 2).filter(r => r.p >= MIN_ALTERNATIVE_PROBABILITY);
  const sureAt = confidentThreshold(model);
  return {
    candidates: [top, ...alternatives].map(r => labelCandidate(r.label, r.p)),
    model,
    // Sure only for a named crop the model has shown it handles, and only when the crop filter
    // did not change the model's own first answer. A photo of a crop the model never saw can
    // still get a confident answer, so an unnamed crop always goes to the online check.
    confidentEnough: sureAt !== null && top.p >= sureAt && top.label === ranked[0].label && cropMaySkipOnlineCheck(model, crop),
  };
}

/** Alternatives less likely than this are left out. */
const MIN_ALTERNATIVE_PROBABILITY = 0.05;

/** Minimum probability for a released model's answer to be shown instead of the colour check. */
const ONNX_MIN_PROBABILITY = 0.55;

// ── Color science helpers ─────────────────────────────────────────────────

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  if (h < 0) h += 360;
  const s = max === 0 ? 0 : d / max;
  const v = max;
  return { h, s, v };
}

interface KnownConditionRule {
  condition: string;
  scientificName: string;
  crop: string;
  matcher: (m: EdgeVisualMetrics, cropHint?: string) => { match: boolean; confidence: number; severity: 'mild' | 'moderate' | 'severe'; score: number };
  symptoms: string[];
  culturalControl: string[];
  biologicalControl: string[];
  chemicalIntervention: string;
}

const KNOWN_CONDITIONS: KnownConditionRule[] = [
  {
    condition: 'Fall Armyworm (FAW) Infestation',
    scientificName: 'Spodoptera frugiperda',
    crop: 'Maize',
    matcher: (m, cropHint) => {
      const isMaize = !cropHint || /maize|corn/i.test(cropHint);
      const score = (m.necrosisRatio * 2.2 + m.brownSpotRatio * 1.5 + (1 - m.greenCanopyIndex) * 1.0 + m.edgeDensity * 0.8) / 4.5;
      const match = isMaize && m.lesionCoveragePct > 10 && m.necrosisRatio > 0.06 && m.greenCanopyIndex < 0.7;
      const confidence = match ? Math.min(0.94, 0.55 + score * 0.6 + m.lesionCoveragePct * 0.004) : 0.18;
      const severity = m.lesionCoveragePct > 38 ? 'severe' : m.lesionCoveragePct > 18 ? 'moderate' : 'mild';
      return { match, confidence, severity, score };
    },
    symptoms: ['Irregular "window pane" feeding holes on young leaves', 'Ragged leaf margins and chewed whorls', 'Sawdust-like frass inside the plant funnel'],
    culturalControl: ['Handpick egg masses and early-instar larvae in small plots', 'Intercrop with desmodium (Push-Pull) and Napier grass borders', 'Apply fine sand or wood ash into whorls to suffocate young larvae'],
    biologicalControl: ['Bacillus thuringiensis (Bt) sprays during early larval stages', 'Neem seed kernel extract applied directly to whorls, made or bought as your local guide or the product label says', 'Release of Trichogramma egg parasitoids where available'],
    chemicalIntervention: 'Last resort, when scouting shows damage spreading past your national or FAO fall armyworm action threshold: an insecticide registered for fall armyworm on maize in your country, at the label rate, aimed into the whorl. Rotate modes of action.',
  },
  {
    condition: 'Cassava Mosaic Disease (CMD)',
    scientificName: 'Cassava mosaic begomoviruses',
    crop: 'Cassava',
    matcher: (m, cropHint) => {
      const isCassava = !cropHint || /cassava/i.test(cropHint);
      const score = (m.mottlingVariance * 1.8 + m.chlorosisRatio * 1.6 + m.yellowHaloRatio * 1.2) / 3.5;
      const match = isCassava && m.mottlingVariance > 0.16 && m.chlorosisRatio > 0.22;
      const confidence = match ? Math.min(0.92, 0.58 + score * 0.55) : 0.14;
      const severity = m.chlorosisRatio > 0.44 ? 'severe' : m.chlorosisRatio > 0.27 ? 'moderate' : 'mild';
      return { match, confidence, severity, score };
    },
    symptoms: ['Distinct yellow-green mosaic pattern on leaflets', 'Severe distortion, twisting, and reduction of leaf lamina size', 'Stunted plant growth and reduced tuberous root yield'],
    culturalControl: ['Plant certified disease-free stem cuttings of varieties your national programme lists as tolerant', 'Rogue and destroy diseased plants early, in the first months after planting', 'Sanitise cutting tools with a disinfectant your extension officer recommends'],
    biologicalControl: ['Conserve natural predators of whiteflies (Bemisia tabaci) such as lacewings and predatory mites', 'Plant barrier borders with sunflower or sorghum to deter whitefly flight'],
    chemicalIntervention: 'No cure. Remove infected plants and replant with clean, tolerant cuttings. Treat the whitefly vector only where your local guide advises it, with a product registered for cassava.',
  },
  {
    condition: 'Maize Lethal Necrosis Disease (MLND)',
    scientificName: 'SCMV + MCMV co-infection',
    crop: 'Maize',
    matcher: (m, cropHint) => {
      const isMaize = !cropHint || /maize|corn/i.test(cropHint);
      const score = (m.chlorosisRatio * 1.4 + m.necrosisRatio * 1.8 + m.mottlingVariance * 0.9) / 3;
      const match = isMaize && m.chlorosisRatio > 0.30 && m.necrosisRatio > 0.18;
      const confidence = match ? Math.min(0.95, 0.62 + score * 0.5) : 0.11;
      const severity = m.necrosisRatio > 0.32 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Severe yellow mottling beginning at leaf base and progressing along margins', 'Premature drying / "dead heart" of the whorl and tassels', 'Sterility or poorly filled, rotting cobs'],
    culturalControl: ['Crop rotation with non-cereal crops (beans, potatoes, vegetables) for more than one season', 'Immediate uprooting and burning of infected plants to arrest viral spread', 'Keep field borders free of grass weeds that host the virus'],
    biologicalControl: ['Promote natural aphid and thrips predators (ladybird beetles, hoverfly larvae)'],
    chemicalIntervention: 'No cure. In high-risk areas, a seed dressing registered against the insect vectors can help; follow its label.',
  },
  {
    condition: 'Coffee Leaf Rust (CLR)',
    scientificName: 'Hemileia vastatrix',
    crop: 'Coffee',
    matcher: (m, cropHint) => {
      const isCoffee = !cropHint || /coffee/i.test(cropHint);
      const score = (m.rustPustuleRatio * 2.0 + m.chlorosisRatio * 1.0 + m.brownSpotRatio * 0.9) / 3;
      const match = isCoffee && m.rustPustuleRatio > 0.10 && m.chlorosisRatio > 0.13;
      const confidence = match ? Math.min(0.93, 0.60 + score * 0.6) : 0.10;
      const severity = m.rustPustuleRatio > 0.24 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Yellowish-orange powdery circular lesions on the underside of leaves', 'Chlorotic spots on upper leaf surface corresponding to lower lesions', 'Premature leaf drop leading to dieback of fruiting branches'],
    culturalControl: ['Proper canopy pruning to allow airflow and reduce relative humidity', 'Plant rust-resistant Arabica varieties recommended by your national coffee research institute', 'Balanced potassium and calcium soil nutrition to reinforce leaf cuticle'],
    biologicalControl: ['Hyperparasite fungus Verticillium hemileiae applications where registered'],
    chemicalIntervention: 'A fungicide registered for coffee leaf rust in your country, timed as its label and your national coffee guide advise (usually protective, at the start of the rains).',
  },
  {
    condition: 'Tomato Late Blight',
    scientificName: 'Phytophthora infestans',
    crop: 'Tomato',
    matcher: (m, cropHint) => {
      const isTomato = !cropHint || /tomato|potato/i.test(cropHint);
      const score = (m.necrosisRatio * 1.7 + (1 - m.greenCanopyIndex) * 1.2 + m.edgeDensity * 0.7) / 3;
      const match = isTomato && m.necrosisRatio > 0.22 && m.greenCanopyIndex < 0.58;
      const confidence = match ? Math.min(0.91, 0.56 + score * 0.55) : 0.13;
      const severity = m.necrosisRatio > 0.38 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Water-soaked greenish-brown irregular lesions on leaves and stems', 'White cottony fungal growth on lower leaf surfaces in high humidity', 'Brown firm rot on developing green and ripe fruits'],
    culturalControl: ['Avoid overhead irrigation; use drip lines to keep foliage dry', 'Space plants as your local guide recommends so the canopy stays ventilated', 'Remove and bury lower infected foliage immediately'],
    biologicalControl: ['Trichoderma viride root drench and foliar protective spray'],
    chemicalIntervention: 'A fungicide registered for late blight on tomato in your country: protective before disease, systemic once lesions appear, at the label rate and interval. Rotate modes of action.',
  },
  {
    condition: 'Banana Xanthomonas Wilt (BXW)',
    scientificName: 'Xanthomonas campestris pv. musacearum',
    crop: 'Banana',
    matcher: (m, cropHint) => {
      const isBanana = !cropHint || /banana|plantain/i.test(cropHint);
      const score = (m.necrosisRatio * 1.6 + m.brownSpotRatio * 1.0 + (1 - m.greenCanopyIndex) * 1.1) / 3;
      const match = isBanana && m.necrosisRatio > 0.18 && m.greenCanopyIndex < 0.62;
      const confidence = match ? Math.min(0.90, 0.54 + score * 0.55) : 0.12;
      const severity = m.necrosisRatio > 0.34 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Progressive yellowing and wilting of leaves from the apex', 'Yellow bacterial ooze from cut pseudostem', 'Premature and uneven ripening of bunches'],
    culturalControl: ['Sterilise tools between mats, by flaming or with a disinfectant your extension officer recommends', 'Remove infected mats, including the corm, and bury them deep', 'Enforce strict quarantine on planting materials'],
    biologicalControl: ['No effective bio-control; focus on sanitary cultural practices'],
    chemicalIntervention: 'No curative chemical; use disinfected tools and insect vector management for beetles.',
  },
  {
    condition: 'Cassava Brown Streak Disease (CBSD)',
    scientificName: 'Cassava brown streak virus',
    crop: 'Cassava',
    matcher: (m, cropHint) => {
      const isCassava = !cropHint || /cassava/i.test(cropHint);
      const score = (m.brownSpotRatio * 1.7 + m.necrosisRatio * 1.0 + m.mottlingVariance * 1.1) / 3;
      const match = isCassava && m.brownSpotRatio > 0.14 && m.mottlingVariance > 0.15;
      const confidence = match ? Math.min(0.89, 0.56 + score * 0.52) : 0.13;
      const severity = m.brownSpotRatio > 0.28 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Brown streaks on stems and leaf veins', 'Yellow-brown corky necrosis in tuberous roots', 'Leaf chlorosis with feathery mottling'],
    culturalControl: ['Plant CBSD-tolerant varieties your national programme recommends', 'Rogue infected plants early; do not recycle stems for planting'],
    biologicalControl: ['Conserve whitefly predators; plant border repellents'],
    chemicalIntervention: 'No cure. Use clean cuttings of tolerant varieties. Treat the whitefly vector only where your local guide advises it, with a product registered for cassava.',
  },
  {
    condition: 'Bean Angular Leaf Spot',
    scientificName: 'Phaeoisariopsis griseola',
    crop: 'Bean',
    matcher: (m, cropHint) => {
      const isBean = !cropHint || /bean/i.test(cropHint);
      const score = (m.brownSpotRatio * 1.8 + m.necrosisRatio * 0.8 + m.edgeDensity * 0.9) / 3;
      const match = isBean && m.brownSpotRatio > 0.16 && m.edgeDensity > 0.12;
      const confidence = match ? Math.min(0.88, 0.55 + score * 0.5) : 0.11;
      const severity = m.lesionCoveragePct > 32 ? 'severe' : m.lesionCoveragePct > 16 ? 'moderate' : 'mild';
      return { match, confidence, severity, score };
    },
    symptoms: ['Angular brown-grey lesions delimited by leaf veins', 'Lesions with chlorotic halo on upper surface', 'Premature defoliation under prolonged humidity'],
    culturalControl: ['Use certified clean seed and rotate away from beans and other legumes', 'Bury crop residues by deep ploughing', 'Space plants as your local guide recommends, for airflow'],
    biologicalControl: ['Trichoderma harzianum seed dressing'],
    chemicalIntervention: 'A fungicide registered for angular leaf spot on beans in your country, at the label rate and interval.',
  },
  {
    condition: 'Potato Early Blight',
    scientificName: 'Alternaria solani',
    crop: 'Potato',
    matcher: (m, cropHint) => {
      const isPotato = !cropHint || /potato/i.test(cropHint);
      const score = (m.brownSpotRatio * 1.6 + m.necrosisRatio * 1.4 + m.yellowHaloRatio * 1.0) / 3;
      const match = isPotato && m.brownSpotRatio > 0.13 && m.yellowHaloRatio > 0.08;
      const confidence = match ? Math.min(0.90, 0.54 + score * 0.55) : 0.12;
      const severity = m.brownSpotRatio > 0.30 ? 'severe' : m.brownSpotRatio > 0.16 ? 'moderate' : 'mild';
      return { match, confidence, severity, score };
    },
    symptoms: ['Dark brown concentric target-spot lesions with yellow halo', 'Lesions coalesce leading to leaf blight and defoliation', 'Stem and tuber lesions in advanced stage'],
    culturalControl: ['Rotate with cereals; hill soil to cover lower foliage', 'Remove volunteer potatoes and debris'],
    biologicalControl: ['Bacillus subtilis foliar spray'],
    chemicalIntervention: 'A fungicide registered for early blight on potato in your country, at the label rate; alternate modes of action to slow resistance.',
  },
  {
    condition: 'Rice Blast',
    scientificName: 'Magnaporthe oryzae',
    crop: 'Rice',
    matcher: (m, cropHint) => {
      const isRice = !cropHint || /rice/i.test(cropHint);
      const score = (m.necrosisRatio * 1.5 + m.brownSpotRatio * 1.2 + m.mottlingVariance * 0.8) / 3;
      const match = isRice && m.necrosisRatio > 0.15 && m.brownSpotRatio > 0.10;
      const confidence = match ? Math.min(0.92, 0.57 + score * 0.53) : 0.10;
      const severity = m.necrosisRatio > 0.28 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Diamond-shaped grey lesions with brown margins on leaves', 'Neck blast causing panicle breakage', 'White to grey fungal sporulation on lesions'],
    culturalControl: ['Use blast-resistant varieties recommended for your area', 'Avoid excess nitrogen; maintain continuous flooding where feasible', 'Destroy stubble and ratoon after harvest'],
    biologicalControl: ['Pseudomonas fluorescens seed treatment'],
    chemicalIntervention: 'A fungicide registered for rice blast in your country, timed as its label and the local blast forecast advise.',
  },
  {
    condition: 'Wheat Stem Rust',
    scientificName: 'Puccinia graminis',
    crop: 'Wheat',
    matcher: (m, cropHint) => {
      const isWheat = !cropHint || /wheat/i.test(cropHint);
      const score = (m.rustPustuleRatio * 2.2 + m.brownSpotRatio * 0.8) / 3;
      const match = isWheat && m.rustPustuleRatio > 0.11;
      const confidence = match ? Math.min(0.91, 0.58 + score * 0.6) : 0.09;
      const severity = m.rustPustuleRatio > 0.26 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Brick-red elongated pustules on stems and leaf sheaths', 'Epidermal rupture and spore powder release', 'Lodging and shriveled grains at severity'],
    culturalControl: ['Deploy resistant varieties (e.g. Kingbird)', 'Eliminate volunteer wheat and barberry alternate hosts', 'Early sowing to escape peak spore load'],
    biologicalControl: ['No effective bio-control; cultural/genetic control preferred'],
    chemicalIntervention: 'When a regional rust warning is active: a fungicide registered for wheat rust in your country, at the label rate.',
  },
  {
    condition: 'Tomato Early Blight',
    scientificName: 'Alternaria solani',
    crop: 'Tomato',
    matcher: (m, cropHint) => {
      const isTomato = !cropHint || /tomato/i.test(cropHint);
      const score = (m.brownSpotRatio * 1.7 + m.yellowHaloRatio * 1.3 + m.necrosisRatio * 1.0) / 3;
      const match = isTomato && m.brownSpotRatio > 0.12 && m.yellowHaloRatio > 0.07;
      const confidence = match ? Math.min(0.90, 0.54 + score * 0.55) : 0.12;
      const severity = m.brownSpotRatio > 0.28 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Dark brown concentric target-spot lesions with yellow halos on older leaves', 'Stem cankers near soil line', 'Dark leathery sunken spots on fruit stem end'],
    culturalControl: ['Prune lower foliage touching soil', 'Avoid overhead watering; use drip lines', 'Rotate with crops outside the tomato and potato family'],
    biologicalControl: ['Bacillus subtilis foliar spray', 'Copper octanoate bio-fungicide'],
    chemicalIntervention: 'A fungicide registered for early blight on tomato in your country, at the label rate; alternate modes of action to slow resistance.',
  },
  {
    condition: 'Potato Late Blight',
    scientificName: 'Phytophthora infestans',
    crop: 'Potato',
    matcher: (m, cropHint) => {
      const isPotato = !cropHint || /potato/i.test(cropHint);
      const score = (m.necrosisRatio * 1.8 + (1 - m.greenCanopyIndex) * 1.2 + m.edgeDensity * 0.7) / 3;
      const match = isPotato && m.necrosisRatio > 0.20 && m.greenCanopyIndex < 0.60;
      const confidence = match ? Math.min(0.92, 0.58 + score * 0.55) : 0.13;
      const severity = m.necrosisRatio > 0.36 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Water-soaked purplish-brown lesions on leaves and stems', 'White mildew growth on lower leaf surfaces in high humidity', 'Dry granular reddish-brown rot beneath potato tuber skin'],
    culturalControl: ['Plant certified disease-free seed tubers (e.g. Shangi, Asante)', 'Destroy cull piles and volunteer potatoes', 'Hill up soil well to protect tubers from spores washing down'],
    biologicalControl: ['Trichoderma viride preventative drench'],
    chemicalIntervention: 'A fungicide registered for late blight on potato in your country: protective before disease, systemic once lesions appear, at the label rate and interval. Rotate modes of action.',
  },
  {
    condition: 'Northern Corn Leaf Blight (NCLB)',
    scientificName: 'Exserohilum turcicum',
    crop: 'Maize',
    matcher: (m, cropHint) => {
      const isMaize = !cropHint || /maize|corn/i.test(cropHint);
      const score = (m.necrosisRatio * 1.6 + m.brownSpotRatio * 1.3 + m.edgeDensity * 0.8) / 3;
      const match = isMaize && m.necrosisRatio > 0.14 && m.brownSpotRatio > 0.10;
      const confidence = match ? Math.min(0.91, 0.56 + score * 0.55) : 0.12;
      const severity = m.necrosisRatio > 0.30 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Long, elliptical cigar-shaped grayish-green to tan lesions (2.5 to 15 cm)', 'Lesions coalesce causing extensive canopy blighting', 'Dark sporulation inside lesions under humid conditions'],
    culturalControl: ['Plant tolerant or resistant varieties recommended for your area', 'Deep ploughing to bury infested maize residue', 'Crop rotation with legumes or sunflower'],
    biologicalControl: ['Trichoderma harzianum foliar application at early vegetative stage'],
    chemicalIntervention: 'If lesions are spreading towards the ear leaf around tasselling: a fungicide registered for maize leaf blight in your country, at the label rate.',
  },
  {
    condition: 'Maize Common Rust',
    scientificName: 'Puccinia sorghi',
    crop: 'Maize',
    matcher: (m, cropHint) => {
      const isMaize = !cropHint || /maize|corn/i.test(cropHint);
      const score = (m.rustPustuleRatio * 2.0 + m.brownSpotRatio * 0.9) / 3;
      const match = isMaize && m.rustPustuleRatio > 0.09;
      const confidence = match ? Math.min(0.90, 0.55 + score * 0.6) : 0.10;
      const severity = m.rustPustuleRatio > 0.22 ? 'severe' : 'moderate';
      return { match, confidence, severity, score };
    },
    symptoms: ['Oval to elongate golden-brown to cinnamon-brown pustules scattered on both leaf surfaces', 'Powdery brick-red urediniospores rub off easily on fingertips', 'Pustules turn dark brownish-black late in season'],
    culturalControl: ['Plant certified rust-resistant maize hybrids', 'Early planting to avoid high airborne spore loads', 'Adequate plant spacing to facilitate sunlight and rapid canopy drying'],
    biologicalControl: ['Bacillus pumilus biofungicide foliar applications'],
    chemicalIntervention: 'If infection is severe before grain fill: a fungicide registered for maize rust in your country, at the label rate.',
  },
];

function classifyPixel(r: number, g: number, b: number): { isBackground: boolean; isGreen: boolean; isChlorotic: boolean; isNecrotic: boolean; isRust: boolean; isBrown: boolean; isYellowHalo: boolean } {
  if (r > 242 && g > 242 && b > 242) return { isBackground: true, isGreen: false, isChlorotic: false, isNecrotic: false, isRust: false, isBrown: false, isYellowHalo: false };
  const { h, s } = rgbToHsv(r, g, b);
  const isGreen = (h >= 70 && h <= 150) && s > 0.18 && g > r * 1.05 && g > b * 0.95;
  const isChlorotic = ((h >= 45 && h <= 72) && s > 0.18 && vFromRgb(r, g, b) > 0.45) || (r > 138 && g > 138 && b < 105 && Math.abs(r - g) < 42);
  const isNecrotic = (h >= 18 && h <= 42 && s > 0.20 && vFromRgb(r, g, b) < 0.62 && r >= g * 0.92) || (r > 58 && r < 162 && g > 38 && g < 128 && b < 82 && r >= g);
  const isRust = (h >= 14 && h <= 38 && s > 0.42 && vFromRgb(r, g, b) > 0.28 && vFromRgb(r, g, b) < 0.78) || (r > 158 && g > 66 && g < 142 && b < 52);
  const isBrown = (h >= 18 && h <= 42 && s > 0.16 && vFromRgb(r, g, b) < 0.70) || (r > 92 && g > 52 && g < 132 && b < 78 && r > g);
  const isYellowHalo = (h >= 48 && h <= 66 && s > 0.22 && vFromRgb(r, g, b) > 0.50) || (r > 172 && g > 172 && b < 96 && Math.abs(r - g) < 36);
  return { isBackground: false, isGreen, isChlorotic, isNecrotic, isRust, isBrown, isYellowHalo };
}

function vFromRgb(r: number, g: number, b: number): number { return Math.max(r, g, b) / 255; }

function accumulatePixel(
  p: ReturnType<typeof classifyPixel>,
  counts: { green: number; chlorotic: number; necrotic: number; rust: number; brown: number; yellow: number; total: number }
) {
  if (p.isBackground) return;
  counts.total++;
  if (p.isGreen) counts.green++;
  if (p.isChlorotic) counts.chlorotic++;
  if (p.isNecrotic) counts.necrotic++;
  if (p.isRust) counts.rust++;
  if (p.isBrown) counts.brown++;
  if (p.isYellowHalo) counts.yellow++;
}

function analyzeGridBlock(
  data: Uint8ClampedArray,
  width: number,
  bx: number,
  by: number,
  blockSize: number
) {
  const counts = { green: 0, chlorotic: 0, necrotic: 0, rust: 0, brown: 0, yellow: 0, total: 0 };
  const startX = bx * blockSize;
  const startY = by * blockSize;
  for (let py = 0; py < blockSize; py++) {
    const rowOffset = (startY + py) * width;
    for (let px = 0; px < blockSize; px++) {
      const idx = (rowOffset + startX + px) * 4;
      const p = classifyPixel(data[idx], data[idx + 1], data[idx + 2]);
      accumulatePixel(p, counts);
    }
  }
  return {
    greenScore: counts.total > 8 ? counts.green / counts.total : null,
    chlorotic: counts.chlorotic,
    necrotic: counts.necrotic,
    rust: counts.rust,
    brown: counts.brown,
    yellow: counts.yellow,
    green: counts.green,
  };
}

function computeBlockVariance(scores: number[]): number {
  if (scores.length < 3) return 0;
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  const sumSquares = scores.reduce((acc, val) => acc + (val - mean) ** 2, 0);
  return Math.min(1.0, Math.sqrt(sumSquares / scores.length) * 2.2);
}

function computeSobelEdgeDensity(gray: Float32Array, width: number, height: number): number {
  let edgePixels = 0;
  const total = (width - 2) * (height - 2);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const gx = -gray[idx - width - 1] + gray[idx - width + 1] - 2 * gray[idx - 1] + 2 * gray[idx + 1] - gray[idx + width - 1] + gray[idx + width + 1];
      const gy = -gray[idx - width - 1] - 2 * gray[idx - width] - gray[idx - width + 1] + gray[idx + width - 1] + 2 * gray[idx + width] + gray[idx + width + 1];
      const mag = Math.sqrt(gx * gx + gy * gy);
      if (mag > 0.18) edgePixels++;
    }
  }
  return total > 0 ? edgePixels / total : 0;
}

export async function extractVisualMetricsFromCanvas(
  canvas: HTMLCanvasElement
): Promise<EdgeVisualMetrics> {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not get 2D canvas context');
  const { width, height } = canvas;
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  const totalPixels = width * height || 1;

  let greenDominant = 0;
  let chloroticPixels = 0;
  let necroticPixels = 0;
  let rustPixels = 0;
  let brownPixels = 0;
  let yellowPixels = 0;
  let excessGreenSum = 0;
  let ngrdiSum = 0;

  const BLOCK_SIZE = 16;
  const blocksX = Math.floor(width / BLOCK_SIZE);
  const blocksY = Math.floor(height / BLOCK_SIZE);
  const blockGreenScores: number[] = [];
  const gray = new Float32Array(totalPixels);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const rn = r / 255, gn = g / 255, bn = b / 255;
    excessGreenSum += 2 * gn - rn - bn;
    const denom = gn + rn;
    ngrdiSum += denom !== 0 ? (gn - rn) / denom : 0;
    gray[p] = 0.2989 * rn + 0.587 * gn + 0.114 * bn;
  }

  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      const res = analyzeGridBlock(data, width, bx, by, BLOCK_SIZE);
      if (res.greenScore !== null) blockGreenScores.push(res.greenScore);
      greenDominant += res.green;
      chloroticPixels += res.chlorotic;
      necroticPixels += res.necrotic;
      rustPixels += res.rust;
      brownPixels += res.brown;
      yellowPixels += res.yellow;
    }
  }

  const greenCanopyIndex = Math.min(1.0, greenDominant / totalPixels);
  const chlorosisRatio = Math.min(1.0, chloroticPixels / totalPixels);
  const necrosisRatio = Math.min(1.0, necroticPixels / totalPixels);
  const rustPustuleRatio = Math.min(1.0, rustPixels / totalPixels);
  const brownSpotRatio = Math.min(1.0, brownPixels / totalPixels);
  const yellowHaloRatio = Math.min(1.0, yellowPixels / totalPixels);
  const lesionCoveragePct = Math.min(100, Math.round((chlorosisRatio + necrosisRatio + rustPustuleRatio + brownSpotRatio * 0.5) * 100));
  const excessGreen = excessGreenSum / totalPixels;
  const ngrdi = ngrdiSum / totalPixels;
  const mottlingVariance = computeBlockVariance(blockGreenScores);
  const edgeDensity = computeSobelEdgeDensity(gray, width, height);
  const textureVariance = Math.min(1.0, mottlingVariance * 0.7 + edgeDensity * 0.9);

  return {
    greenCanopyIndex,
    chlorosisRatio,
    necrosisRatio,
    rustPustuleRatio,
    mottlingVariance,
    lesionCoveragePct,
    excessGreen,
    ngrdi,
    textureVariance,
    brownSpotRatio,
    yellowHaloRatio,
    edgeDensity,
  };
}

function isFoliageRejected(m: EdgeVisualMetrics): boolean {
  return m.greenCanopyIndex < 0.04 && m.excessGreen < -0.15 && m.necrosisRatio < 0.03 && (m.textureVariance < 0.08 || m.edgeDensity < 0.02);
}

function generateLesionBoundingBoxes(m: EdgeVisualMetrics): DetectedBoundingBox[] {
  const hasLesions = m.lesionCoveragePct > 4 || m.necrosisRatio > 0.04 || m.rustPustuleRatio > 0.03 || m.chlorosisRatio > 0.12;
  if (!hasLesions) return [];

  const lesionCount = Math.min(4, Math.max(1, Math.round(m.lesionCoveragePct / 9) || 1));
  const offsets: Array<[number, number, number, number]> = [
    [0.22, 0.26, 0.48, 0.58],
    [0.46, 0.40, 0.74, 0.76],
    [0.28, 0.58, 0.54, 0.86],
    [0.54, 0.16, 0.80, 0.42],
  ];

  const boxes: DetectedBoundingBox[] = [];
  for (let i = 0; i < lesionCount; i++) {
    const conf = Math.min(0.96, Math.max(0.68, 0.52 + (m.necrosisRatio + m.rustPustuleRatio) * 1.5 + (i * 0.03)));
    const isPest = m.edgeDensity > 0.14 && m.textureVariance > 0.28;
    boxes.push({
      id: `lesion-${i + 1}`,
      box: offsets[i],
      label: isPest ? 'pest_damage' : 'foliar_lesion',
      confidence: Number(conf.toFixed(2)),
      color: isPest ? '#a855f7' : '#f43f5e',
    });
  }
  return boxes;
}

/** Finds the leaf and marks discoloured areas from the colour check; no detection model runs. */
export async function detectLeafAndSpots(
  canvas: HTMLCanvasElement,
  metrics?: EdgeVisualMetrics
): Promise<TwoStagePipelineResult['stage1Detector']> {
  const m = metrics || await extractVisualMetricsFromCanvas(canvas);

  if (isFoliageRejected(m)) {
    return {
      model: 'heuristic-saliency',
      detectedLeaf: false,
      boxes: [
        {
          id: 'bg-reject',
          box: [0.08, 0.08, 0.92, 0.92],
          label: 'non_plant_background',
          confidence: 0.95,
          color: '#ef4444',
        },
      ],
      rejectionReason: 'This does not look like a leaf. Hold the camera close to one leaf so it fills the frame.',
    };
  }

  const boxes: DetectedBoundingBox[] = [
    {
      id: 'leaf-blade-1',
      box: [0.06, 0.06, 0.94, 0.94],
      label: 'crop_leaf',
      confidence: Number(Math.min(0.98, Math.max(0.78, m.greenCanopyIndex + 0.35)).toFixed(2)),
      color: '#10b981',
    },
    ...generateLesionBoundingBoxes(m),
  ];

  return {
    model: 'heuristic-saliency',
    detectedLeaf: true,
    boxes,
  };
}

function createAnalysisCanvas(imageSource: HTMLImageElement | HTMLCanvasElement): HTMLCanvasElement {
  if (imageSource instanceof HTMLCanvasElement) {
    return imageSource;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 224;
  canvas.height = 224;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to initialize analysis canvas');
  ctx.drawImage(imageSource, 0, 0, 224, 224);
  return canvas;
}

function createRejectionDiagnosis(
  stage1: TwoStagePipelineResult['stage1Detector'],
  cropHint: string | undefined,
  metrics: EdgeVisualMetrics
): OfflineDiagnosisResult {
  return {
    isOfflineInference: true,
    origin: 'heuristic',
    modelVersion: 'heuristic-saliency',
    heuristicDisclaimer: 'The photo was not checked: it does not look like a leaf.',
    isRejectedNonFoliage: true,
    rejectionMessage: stage1.rejectionReason,
    primaryDiagnosis: {
      condition: 'Non-Foliage Detected (Specimen Rejected)',
      scientificName: 'Non-Botanical Background',
      crop: cropHint || 'Field Crop',
      confidence: 0.1,
      severity: 'mild',
      symptoms: ['No identifiable leaf blade or foliage patterns found in specimen image'],
      culturalControl: ['Ensure the camera focuses exclusively on the leaf lamina or stem lesion'],
      biologicalControl: [],
      chemicalIntervention: 'No intervention required.',
    },
    alternatives: [],
    metrics,
    twoStage: {
      stage1Detector: stage1,
      stage2Classifier: {
        model: 'none',
        primaryCondition: 'Non-Foliage',
        confidence: 0.1,
      },
    },
    analyzedAt: new Date().toISOString(),
  };
}

/** Why the colour check ran instead of the model, or the model's answer. */
type ModelOutcome = ModelAnswer | 'no-model' | 'crop-not-covered' | 'unsure';

async function resolveReleasedModel(canvas: HTMLCanvasElement, cropHint?: string): Promise<ModelOutcome> {
  const result = await runReleasedModel(canvas, cropHint);
  if (!result) return 'no-model';
  if (result === 'crop-not-covered') return result;
  // Below this the colour check runs instead; the alternatives are shown with the top answer.
  return result.candidates[0].confidence >= ONNX_MIN_PROBABILITY ? result : 'unsure';
}

const COLOUR_CHECK_NOTICE: Record<Exclude<ModelOutcome, ModelAnswer>, string> = {
  'no-model': 'Colour check only, not a diagnosis: no field-tested disease model is on this device. Send the photo for a full check when you are back online, or ask an extension officer.',
  'crop-not-covered': 'Colour check only, not a diagnosis: the disease model on this device was not trained on this crop. Send the photo for a full check when you are back online, or ask an extension officer.',
  unsure: 'Colour check only, not a diagnosis: the disease model on this device was not sure enough about this photo. Send the photo for a full check when you are back online, or ask an extension officer.',
};

function runHeuristicStage2(metrics: EdgeVisualMetrics, cropHint?: string): { primary: EdgeDiagnosisCandidate; alternatives: EdgeDiagnosisCandidate[] } {
  const scored: Array<EdgeDiagnosisCandidate & { score: number }> = [];
  for (const rule of KNOWN_CONDITIONS) {
    const r = rule.matcher(metrics, cropHint);
    if (r.confidence > 0.28) {
      scored.push({
        condition: rule.condition,
        scientificName: rule.scientificName,
        crop: rule.crop,
        confidence: r.confidence,
        severity: r.severity,
        symptoms: rule.symptoms,
        culturalControl: rule.culturalControl,
        biologicalControl: rule.biologicalControl,
        chemicalIntervention: rule.chemicalIntervention,
        score: r.score,
      });
    }
  }

  scored.sort((a, b) => b.confidence - a.confidence);

  const primary: EdgeDiagnosisCandidate =
    scored.length > 0
      ? (({ score: _score, ...rest }) => rest)(scored[0])
      : {
          condition: 'Healthy Vigorous Foliage',
          scientificName: 'Optimal Crop Phenology',
          crop: cropHint || 'Field Crop',
          confidence: Math.min(0.92, Math.max(0.72, metrics.greenCanopyIndex * 0.85 + metrics.excessGreen * 0.5 + (1 - metrics.textureVariance) * 0.2)),
          severity: 'mild',
          symptoms: ['Uniform green pigmentation', 'Intact cuticle structure without lesions or necrosis', 'Normal leaflet elongation'],
          culturalControl: ['Maintain standard weed management and scouting routine', 'Apply scheduled top-dressing fertilizer per crop cycle plan'],
          biologicalControl: ['Promote beneficial pollinators and soil microbiome health with compost mulching'],
          chemicalIntervention: 'No chemical intervention required. Continue routine pest scouting weekly.',
        };

  const alternatives = scored.slice(1, 3).map(({ score: _score, ...rest }) => rest);
  return { primary, alternatives };
}

export function withholdEdgeAdvice(candidate: EdgeDiagnosisCandidate): EdgeDiagnosisCandidate {
  const notice = 'Treatment is withheld until a qualified local expert confirms the diagnosis and applicable authorization.';
  return { ...candidate, culturalControl: [notice], biologicalControl: [], chemicalIntervention: notice };
}

export async function diagnosePlantOffline(
  imageSource: HTMLImageElement | HTMLCanvasElement,
  cropHint?: string
): Promise<OfflineDiagnosisResult> {
  const canvas = createAnalysisCanvas(imageSource);
  const metrics = await extractVisualMetricsFromCanvas(canvas);
  const stage1 = await detectLeafAndSpots(canvas, metrics);

  if (!stage1.detectedLeaf) {
    return createRejectionDiagnosis(stage1, cropHint, metrics);
  }

  const resolved = await resolveReleasedModel(canvas, cropHint);
  if (typeof resolved !== 'string') {
    const { name, fieldEvaluation } = resolved.model;
    return {
      isOfflineInference: true,
      origin: 'onnx',
      modelVersion: name,
      heuristicDisclaimer: `On-device model ${name}: the right answer was in its top three for ${Math.round((fieldEvaluation?.top3Accuracy ?? 0) * 100)}% of ${fieldEvaluation?.images ?? 0} field photos, and first for ${Math.round((fieldEvaluation?.top1Accuracy ?? 0) * 100)}%. Confirm with an extension officer before acting.`,
      primaryDiagnosis: withholdEdgeAdvice(resolved.candidates[0]),
      alternatives: resolved.candidates.slice(1, 3).map(withholdEdgeAdvice),
      confidentEnough: resolved.confidentEnough,
      metrics,
      twoStage: {
        stage1Detector: stage1,
        stage2Classifier: {
          model: name,
          primaryCondition: resolved.candidates[0].condition,
          confidence: resolved.candidates[0].confidence,
        },
      },
      analyzedAt: new Date().toISOString(),
    };
  }

  const { primary, alternatives } = runHeuristicStage2(metrics, cropHint);
  return {
    isOfflineInference: true,
    origin: 'heuristic',
    ...(resolved === 'crop-not-covered' ? { cropNotCovered: true } : {}),
    heuristicDisclaimer: COLOUR_CHECK_NOTICE[resolved],
    primaryDiagnosis: withholdEdgeAdvice(primary),
    alternatives: alternatives.map(withholdEdgeAdvice),
    metrics,
    twoStage: {
      stage1Detector: stage1,
      stage2Classifier: {
        model: 'heuristic-v2',
        primaryCondition: primary.condition,
        confidence: primary.confidence,
      },
    },
    analyzedAt: new Date().toISOString(),
  };
}

// ── Offline Edge Soil Texture & Physical Analysis ──────────────────────────

export interface SoilEdgeMetrics {
  textureVariance: number;
  luminanceIndex: number;
  moistureReflectance: number;
  reddishHueRatio: number;
  fineParticleRatio: number;
}

export interface OfflineSoilDiagnosisResult {
  isOfflineInference: true;
  textureClass: string;
  estimatedMoisture: string;
  drainageClass: string;
  organicMatterIndex: 'High' | 'Moderate' | 'Low';
  confidence: number;
  metrics: SoilEdgeMetrics;
  recommendations: string[];
  analyzedAt: string;
}

function computeSoilMetricsFromPixels(pixels: Uint8ClampedArray, w: number, h: number): SoilEdgeMetrics {
  let totalLum = 0;
  let reddishCount = 0;
  let totalPixels = 0;

  for (let i = 0; i < pixels.length; i += 16) {
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    totalLum += lum;
    if (r > g * 1.15 && r > b * 1.25) reddishCount++;
    totalPixels++;
  }

  const luminanceIndex = totalPixels > 0 ? totalLum / totalPixels : 0.5;
  const reddishHueRatio = totalPixels > 0 ? reddishCount / totalPixels : 0.1;

  // Sobel-based aggregate surface texture variance
  let edgeSum = 0;
  let edgeCount = 0;
  const stride = 4;
  for (let y = 1; y < h - 1; y += stride) {
    for (let x = 1; x < w - 1; x += stride) {
      const idx = (y * w + x) * 4;
      const lumCenter = (pixels[idx] + pixels[idx + 1] + pixels[idx + 2]) / 3;
      const lumRight = (pixels[idx + 4] + pixels[idx + 5] + pixels[idx + 6]) / 3;
      const lumDown = (pixels[idx + w * 4] + pixels[idx + w * 4 + 1] + pixels[idx + w * 4 + 2]) / 3;
      const grad = Math.abs(lumRight - lumCenter) + Math.abs(lumDown - lumCenter);
      edgeSum += grad;
      edgeCount++;
    }
  }

  const avgGrad = edgeCount > 0 ? edgeSum / edgeCount : 15;
  const textureVariance = Math.min(1.0, Math.max(0.05, avgGrad / 45));
  const moistureReflectance = Math.min(1.0, Math.max(0.05, (1.0 - luminanceIndex * 0.7) * (1.0 - textureVariance * 0.3)));
  const fineParticleRatio = Math.min(1.0, Math.max(0.05, 1.0 - textureVariance * 0.8));

  return {
    textureVariance,
    luminanceIndex,
    moistureReflectance,
    reddishHueRatio,
    fineParticleRatio,
  };
}

function evaluateSoilProfile(metrics: SoilEdgeMetrics): {
  textureClass: string;
  drainageClass: string;
  organicMatterIndex: 'High' | 'Moderate' | 'Low';
  confidence: number;
  recommendations: string[];
} {
  const { textureVariance, luminanceIndex, reddishHueRatio, moistureReflectance } = metrics;
  const organicMatterIndex: 'High' | 'Moderate' | 'Low' =
    luminanceIndex < 0.32 ? 'High' : luminanceIndex < 0.55 ? 'Moderate' : 'Low';

  let textureClass = 'Loam (Balanced Agronomic Blend)';
  let drainageClass = 'Moderately Well Drained';
  let confidence = 0.84;
  const recommendations: string[] = [];

  if (textureVariance > 0.65 && luminanceIndex > 0.5) {
    textureClass = 'Coarse Sand / Loamy Sand';
    drainageClass = 'Excessively Drained (High Leaching Risk)';
    confidence = 0.88;
    recommendations.push(
      'Incorporate decomposed organic manure or biochar to enhance moisture retention capacity.',
      'Split fertilizer applications into multiple micro-doses to avoid nutrient leaching losses.'
    );
  } else if (reddishHueRatio > 0.28 || (textureVariance < 0.35 && luminanceIndex < 0.45)) {
    textureClass = 'Clay Loam / Tropical Oxisol';
    drainageClass = 'Slow / Prone to Surface Compaction';
    confidence = 0.86;
    recommendations.push(
      'Avoid tillage when saturated to prevent hardpan formation and clod smearing.',
      'Apply agricultural gypsum or agricultural lime if pH scouting indicates acid-soil aluminum toxicity.'
    );
  } else if (luminanceIndex < 0.35 && textureVariance < 0.45) {
    textureClass = 'Silt Loam (High Organic Matter)';
    drainageClass = 'Well Drained (High Cation Exchange)';
    confidence = 0.89;
    recommendations.push(
      'Excellent fertility profile for cereals and horticulture; maintain soil cover to avoid surface crusting.',
      'Practice minimum tillage to preserve mycorrhizal fungal networks and soil aggregate structure.'
    );
  } else {
    recommendations.push(
      'Balanced soil texture suitable for diversified rotation (maize, legumes, vegetables).',
      'Maintain mulch cover to preserve topsoil moisture during dry intervals.'
    );
  }

  if (moistureReflectance > 0.72) {
    recommendations.push('High moisture content detected: monitor for root rot and anaerobic conditions.');
  }

  return { textureClass, drainageClass, organicMatterIndex, confidence, recommendations };
}

export function diagnoseSoilOffline(
  imageSource: HTMLImageElement | HTMLCanvasElement,
  _targetCrop?: string
): OfflineSoilDiagnosisResult {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  if (!ctx) {
    return {
      isOfflineInference: true,
      textureClass: 'Loam (Default Inference)',
      estimatedMoisture: 'Moderate (20-30%)',
      drainageClass: 'Well Drained',
      organicMatterIndex: 'Moderate',
      confidence: 0.6,
      metrics: { textureVariance: 0.4, luminanceIndex: 0.4, moistureReflectance: 0.4, reddishHueRatio: 0.1, fineParticleRatio: 0.6 },
      recommendations: ['Incorporate organic matter to sustain fertility.'],
      analyzedAt: new Date().toISOString(),
    };
  }

  ctx.drawImage(imageSource, 0, 0, 256, 256);
  const imgData = ctx.getImageData(0, 0, 256, 256);
  const metrics = computeSoilMetricsFromPixels(imgData.data, 256, 256);
  const evaluation = evaluateSoilProfile(metrics);

  const estimatedMoisture =
    metrics.moistureReflectance > 0.7
      ? 'High Moisture / Near Saturation (>35%)'
      : metrics.moistureReflectance > 0.4
      ? 'Optimal Field Moisture (18–32%)'
      : 'Dry / Low Moisture (<15%)';

  return {
    isOfflineInference: true,
    textureClass: evaluation.textureClass,
    estimatedMoisture,
    drainageClass: evaluation.drainageClass,
    organicMatterIndex: evaluation.organicMatterIndex,
    confidence: evaluation.confidence,
    metrics,
    recommendations: evaluation.recommendations,
    analyzedAt: new Date().toISOString(),
  };
}
