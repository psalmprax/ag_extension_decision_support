import crypto from 'crypto';

/**
 * Conservative decision-support primitives shared by the advisory delivery path and ingestion.
 * A public URL or a successful download is not, by itself, a licence to store, train on,
 * redistribute, or use a dataset in a commercial service.
 */

export type SourceUse =
  | 'commercial_service'
  | 'advisory_context'
  | 'local_farm_decision'
  | 'model_training'
  | 'persistent_storage'
  | 'redistribution';

export interface SourcePolicy {
  id: string;
  name: string;
  version: string;
  licence: string;
  licenceUrl: string;
  sourceUrl: string;
  rightsVerified: boolean;
  allowed: Readonly<Record<SourceUse, boolean>>;
  attribution: string;
  restrictions: string[];
  /** A spatially regional product must not be presented as a farm measurement. */
  maximumDecisionScale: 'farm' | 'regional' | 'national' | 'research_only';
  reviewedAt: string;
}

const denyAll = {
  commercial_service: false,
  advisory_context: false,
  local_farm_decision: false,
  model_training: false,
  persistent_storage: false,
  redistribution: false,
} as const;

/**
 * These entries are intentionally narrow. Where the publisher provides a data licence but
 * its API, derived product, or commercial-service terms are not settled, the use is denied
 * until an administrator records and verifies the exact product-level terms.
 */
export const SOURCE_POLICIES: readonly SourcePolicy[] = [
  {
    id: 'chirps3',
    name: 'CHIRPS version 3 precipitation',
    version: '3',
    licence: 'CC BY 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://chc.ucsb.edu/data/chirps3',
    rightsVerified: true,
    allowed: {
      commercial_service: true,
      advisory_context: true,
      local_farm_decision: false,
      model_training: true,
      persistent_storage: true,
      redistribution: true,
    },
    attribution: 'Climate Hazards Center Infrared Precipitation with Stations version 3 (CHIRPS3), accessed on the recorded acquisition date; https://doi.org/10.15780/G2JQ0P.',
    restrictions: [
      'Provide CC BY 4.0 attribution and identify modifications.',
      'Do not imply endorsement by UCSB, the Climate Hazards Center, or contributing institutions.',
      'Rainfall grids are estimates and are not on-farm rain-gauge observations.',
    ],
    maximumDecisionScale: 'regional',
    reviewedAt: '2026-12-06',
  },
  {
    id: 'soilgrids',
    name: 'ISRIC SoilGrids',
    version: 'current-data-release',
    licence: 'CC BY 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://isric.org/explore/soilgrids/',
    rightsVerified: true,
    allowed: {
      commercial_service: true,
      advisory_context: true,
      local_farm_decision: false,
      model_training: true,
      persistent_storage: true,
      redistribution: true,
    },
    attribution: 'SoilGrids, ISRIC - World Soil Information, Poggio et al.; CC BY 4.0.',
    restrictions: [
      'Attribute ISRIC and identify modifications.',
      '250 m modelled predictions are regional baseline context, not a soil test or plot-level measurement.',
      'Do not use the global model as the sole basis for a farm-specific fertilizer or liming prescription.',
    ],
    maximumDecisionScale: 'regional',
    reviewedAt: '2026-12-06',
  },
  {
    id: 'nasa-power',
    name: 'NASA POWER meteorology and solar data',
    version: 'record-release-and-parameter-set-at-acquisition',
    licence: 'Public/free access; product-specific reuse terms require confirmation',
    licenceUrl: 'https://power.larc.nasa.gov/docs/referencing/',
    sourceUrl: 'https://power.larc.nasa.gov/',
    rightsVerified: true,
    allowed: {
      commercial_service: true,
      advisory_context: true,
      local_farm_decision: false,
      model_training: true,
      persistent_storage: true,
      redistribution: true,
    },
    attribution: 'NASA Langley Research Center Prediction Of Worldwide Energy Resources (POWER) project; cite the service/version and date accessed. Send publication or other-use notification to the POWER project, and notify the project if data are redistributed to other researchers.',
    restrictions: [
      'Cite NASA POWER and record service version, parameter set, and access date.',
      'Notify the POWER project of publications or other use, and notify it when transmitting data to other researchers.',
      'POWER grid values are modelled or satellite-derived at the source-product resolution, not local weather-station readings.',
      'Do not present the source grid at finer resolution than the product supports.',
    ],
    maximumDecisionScale: 'regional',
    reviewedAt: '2026-12-06',
  },
  {
    id: 'faostat',
    name: 'FAO corporate statistical databases / FAOSTAT',
    version: 'terms-as-of-2026-12-06',
    licence: 'CC BY 4.0 plus FAO Statistical Database Terms of Use',
    licenceUrl: 'https://www.fao.org/contact-us/terms/db-terms-of-use/',
    sourceUrl: 'https://www.fao.org/faostat/',
    rightsVerified: false,
    allowed: {
      commercial_service: false,
      advisory_context: false,
      local_farm_decision: false,
      model_training: false,
      persistent_storage: false,
      redistribution: false,
    },
    attribution: 'FAO corporate statistical database; the precise dataset, metadata, access date, and applicable additional terms must be recorded.',
    restrictions: [
      'The additional terms prohibit using these datasets for or in conjunction with promotion of a commercial enterprise, its products, or services.',
      'Do not enable in a paid advisory product without written FAO clarification/permission for the intended use.',
      'National or annual aggregates are not current local market quotations or farm measurements.',
    ],
    maximumDecisionScale: 'research_only',
    reviewedAt: '2026-12-06',
  },
  {
    id: 'giews-fpma',
    name: 'FAO GIEWS Food Prices Monitoring and Analysis products',
    version: 'per-series-and-product',
    licence: 'FAO GIEWS FPMA product-specific terms; commercial promotion restriction requires written clarification',
    licenceUrl: 'https://www.fao.org/giews/food-prices/tool/public/',
    sourceUrl: 'https://www.fao.org/giews/food-prices/tool/public/',
    rightsVerified: false,
    allowed: denyAll,
    attribution: 'FAO Global Information and Early Warning System (GIEWS), Food Prices Monitoring and Analysis; cite the exact product and access date.',
    restrictions: [
      'Public access and download do not by themselves establish permission for a paid commercial advisory service, redistribution or model training.',
      'Obtain and record written FAO clarification for the exact price series and intended commercial use.',
      'Market observations require source date, market, unit, currency and commodity definition; they are not farm-gate quotations unless the source specifies that market.',
    ],
    maximumDecisionScale: 'national',
    reviewedAt: '2026-12-06',
  },
  {
    id: 'fao-crop-guides',
    name: 'FAO crop and extension publications',
    version: 'per-publication',
    licence: 'Publication-specific rights must be checked',
    licenceUrl: 'https://www.fao.org/publications/',
    sourceUrl: 'https://www.fao.org/publications/',
    rightsVerified: false,
    allowed: denyAll,
    attribution: 'Cite the exact publication and publisher terms.',
    restrictions: ['No bulk ingestion, persistent storage, embedding, redistribution, or model training until the individual work licence is verified.'],
    maximumDecisionScale: 'research_only',
    reviewedAt: '2026-12-06',
  },
  {
    id: 'cabi-plantwise',
    name: 'CABI PlantwisePlus Knowledge Bank',
    version: 'per-resource',
    licence: 'Resource/API licence must be confirmed',
    licenceUrl: 'https://plantwiseplusknowledgebank.org/',
    sourceUrl: 'https://plantwiseplusknowledgebank.org/',
    rightsVerified: false,
    allowed: denyAll,
    attribution: 'Cite the exact CABI resource under its permitted terms.',
    restrictions: ['No automated scraping, persistent ingestion, embedding, redistribution, or training until written/API rights are recorded.'],
    maximumDecisionScale: 'research_only',
    reviewedAt: '2026-12-06',
  },
  {
    id: 'cgiar-iita',
    name: 'CGIAR / IITA publications',
    version: 'per-publication',
    licence: 'Publication-specific rights must be checked',
    licenceUrl: 'https://www.iita.org/',
    sourceUrl: 'https://www.iita.org/',
    rightsVerified: false,
    allowed: denyAll,
    attribution: 'Cite the individual IITA/CGIAR publication and its licence.',
    restrictions: ['An openly viewable report is not automatically licensed for bulk ingestion, redistribution, or model training.'],
    maximumDecisionScale: 'research_only',
    reviewedAt: '2026-12-06',
  },
  {
    id: 'fews-net',
    name: 'FEWS NET reports and products',
    version: 'per-product',
    licence: 'Product-specific terms must be checked',
    licenceUrl: 'https://fews.net/',
    sourceUrl: 'https://fews.net/',
    rightsVerified: false,
    allowed: denyAll,
    attribution: 'Cite the exact FEWS NET product and its applicable terms.',
    restrictions: ['No automated persistent storage, embedding, redistribution, or training until the exact product terms are verified.'],
    maximumDecisionScale: 'research_only',
    reviewedAt: '2026-12-06',
  },
  {
    id: 'copernicus-sentinel',
    name: 'Copernicus Sentinel satellite products',
    version: 'per-product-and-processing-level',
    licence: 'Copernicus Sentinel Data Legal Notice / Regulation (EU) 2021/696 Article 53',
    licenceUrl: 'https://cds.climate.copernicus.eu/licences/ec-sentinel',
    sourceUrl: 'https://dataspace.copernicus.eu/',
    rightsVerified: true,
    allowed: {
      commercial_service: true,
      advisory_context: true,
      local_farm_decision: false,
      model_training: true,
      persistent_storage: true,
      redistribution: true,
    },
    attribution: 'Copernicus Sentinel data. Identify the product, processing level, acquisition date and any modifications; do not imply EU/ESA endorsement.',
    restrictions: [
      'The open policy applies to Copernicus Sentinel data and service information, not every image, document, map layer or other portal content.',
      'Check product metadata for third-party inputs, security restrictions and source-specific limitations.',
      'Satellite indices are derived observations and require cloud, quality, field-boundary and ground-truth checks before agronomic decisions.',
    ],
    maximumDecisionScale: 'regional',
    reviewedAt: '2026-12-06',
  },
  {
    id: 'worldcereal',
    name: 'WorldCereal products',
    version: 'per-product',
    licence: 'Product and distribution-specific terms must be checked',
    licenceUrl: 'https://esa-worldcereal.org/',
    sourceUrl: 'https://esa-worldcereal.org/',
    rightsVerified: false,
    allowed: denyAll,
    attribution: 'Cite the exact WorldCereal product, version, and provider.',
    restrictions: ['Do not treat a catalogue listing or downstream mirror as proof of the licence for every product.'],
    maximumDecisionScale: 'regional',
    reviewedAt: '2026-12-06',
  },
] as const;

const SOURCE_ALIASES: Readonly<Record<string, string>> = {
  chirps: 'chirps3',
  'chirps-rainfall': 'chirps3',
  'chirps-v3': 'chirps3',
  'nasa_power': 'nasa-power',
  'nasa power': 'nasa-power',
  'soilgrids-isric': 'soilgrids',
  'fao-stat': 'faostat',
  'fao_crop_guides': 'fao-crop-guides',
  cabi: 'cabi-plantwise',
  cabi_plantwise: 'cabi-plantwise',
  iita: 'cgiar-iita',
  iita_agronomy: 'cgiar-iita',
  africarice: 'cgiar-iita',
  fewsnet: 'fews-net',
  giews: 'giews-fpma',
  fpma: 'giews-fpma',
};

export interface SourceUseDecision {
  sourceId: string;
  use: SourceUse;
  allowed: boolean;
  policy: SourcePolicy | null;
  reason: string;
  attribution: string | null;
}

export function resolveSourcePolicy(sourceId: string): SourcePolicy | null {
  const key = sourceId.trim().toLowerCase();
  const canonical = SOURCE_ALIASES[key] || key;
  return SOURCE_POLICIES.find(policy => policy.id === canonical) || null;
}

export function assessSourceUse(sourceId: string, use: SourceUse, scale?: 'farm' | 'regional' | 'national'): SourceUseDecision {
  const policy = resolveSourcePolicy(sourceId);
  if (!policy) {
    return {
      sourceId, use, allowed: false, policy: null,
      reason: 'Unknown source: no verified licence or permitted-use record exists. Fail closed.',
      attribution: null,
    };
  }
  if (policy.id === 'faostat' && use === 'commercial_service') {
    return {
      sourceId: policy.id, use, allowed: false, policy,
      reason: 'FAO statistical database terms prohibit use in conjunction with promotion of a commercial enterprise or service; obtain written clarification for any proposed use.',
      attribution: policy.attribution,
    };
  }
  if (!policy.rightsVerified || !policy.allowed[use]) {
    return {
      sourceId: policy.id, use, allowed: false, policy,
      reason: 'The exact product-level rights for this use have not been verified; approval is required before use.',
      attribution: policy.attribution,
    };
  }
  if (use === 'local_farm_decision' && scale === 'farm' && policy.maximumDecisionScale !== 'farm') {
    return {
      sourceId: policy.id, use, allowed: false, policy,
      reason: 'The dataset resolution/validation does not support a plot-level decision; obtain a local measurement or independent confirmation.',
      attribution: policy.attribution,
    };
  }
  return {
    sourceId: policy.id, use, allowed: true, policy,
    reason: 'Allowed subject to the source attribution and restrictions recorded in the policy.',
    attribution: policy.attribution,
  };
}

/** Fertiliser words, verbs and nouns alike: fertiliser, fertilise, fertilizante, fertilisé, fertilice, urea… */
/** Fertiliser words: English and Romance roots, and the plain word in the pilot languages (engrais, mbolea, abono, adubo). */
const FERTILISER_WORD = /\b(?:fertili[sz]\w*|fertilic\w*|engrais|mbolea|abonos?|adubos?|urea|npk|dap|sul(?:ph|f)ate of ammonia|ammonium sul(?:ph|f)ate)\b/iu;
/** Fertiliser abbreviations, matched in capitals only: "can" is also a verb. */
const FERTILISER_ABBREVIATION = /\b(?:CAN|SSP|TSP|MOP)\b/u;
const mentionsFertiliser = (text: string) => FERTILISER_WORD.test(text) || FERTILISER_ABBREVIATION.test(text);

/** Buying, selling or paying for an input. */
const PRICE_CUE = /\b(?:costs?|costing|price[sd]?|pricing|kes|ksh|usd|ngn|ugx|tzs|ghs|shillings?|naira|cedis?|dollars?|subsid\w*|vouchers?|portal|agro-?dealers?|stockists?|shops?|depots?|buy\w*|bought|sell\w*|sold|markets?|afford\w*)\b|\$\s?\d/iu;

/** Putting an input on a field. Endings are closed so that "additional", "prices dropped" or "digital" are not verbs here. */
const APPLICATION_VERB = /\b(?:appl(?:y|ies|ied|ying)|add(?:s|ed|ing)?|us(?:e|es|ed|ing)|put(?:s|ting)?|spread(?:s|ing)?|broadcast(?:s|ing)?|sprinkl(?:e|es|ed|ing)|scatter(?:s|ed|ing)?|plac(?:e|es|ed|ing)|drop(?:s|ping)?|dig(?:s|ging)?|work(?:s|ed|ing)? in|feed(?:s|ing)?|band(?:s|ed|ing)?|split(?:s|ting)?|top[- ]?dress\w*|side[- ]?dress\w*|incorporat(?:e|es|ed|ing)|giv(?:e|es|en|ing)|mix(?:es|ed|ing)?|fertili[sz](?:e|es|ed|ing))\b/iu;
/** An amount for an area or a plant: the shape of a rate, whatever the words around it. */
const AREA_AMOUNT_CUE = /\b(?:per|each|every|for each|for every|an?)\s+(?:acre|ha|hectare|plant|hole|planting hole|stand|row|square met(?:re|er))s?\b|\bat planting\b/iu;
const APPLICATION_CUE = { test: (text: string) => APPLICATION_VERB.test(text) || AREA_AMOUNT_CUE.test(text) };
/** What a sentence after the fertiliser's name applies: "it", "them", "some", or a measure ("one bottle top"). */
const REFERRED_AMOUNT = /\b(?:it|them|some|this|that|these|those)\b|\b(?:a|an|one|two|three|four|five|half(?: a)?|\d+(?:[.,]\d+)?)\s*(?:handfuls?|bottle ?tops?|tea ?spoons?|table ?spoons?|cups?|spoons?|kgs?|g|grams?|bags?|sacks?|tins?|pinch(?:es)?)\b/iu;

/** Named active ingredients: telling a farmer to use one is a prescription, with or without a rate. */
const PESTICIDE_PRODUCT = /\b(?:mancozeb|glyphosate|chlorpyrifos|cypermethrin|paraquat|atrazine|lambda-?cyhalothrin|imidacloprid|emamectin|metalaxyl|copper oxychloride|dimethoate)\b/iu;

/** English answers: the only language whose sentences this check reads for price talk. */
const isEnglish = (language?: string) => /^en(?:[-_]|$)/i.test(language ?? '');

const sentencesOf = (text: string) => text.split(/(?<=[.!?;])\s+|\n+/u).filter(sentence => sentence.trim());

/**
 * Whether the answer tells the farmer to put fertiliser or a named pesticide on the crop. In an
 * English answer a sentence about fertiliser counts unless it is only about buying or price (a
 * cost, a subsidy, where to buy) with no application verb and no amount for an area or a plant.
 * In other languages, and when the language is unknown, any fertiliser word counts.
 */
function instructsInputUse(answerText: string, language?: string): boolean {
  if (!isEnglish(language)) return mentionsFertiliser(answerText);
  const sentences = sentencesOf(answerText);
  const aboutFertiliser = mentionsFertiliser(answerText);
  return sentences.some(sentence => {
    if (PESTICIDE_PRODUCT.test(sentence) && APPLICATION_CUE.test(sentence)) return true;
    if (!aboutFertiliser) return false;
    if (mentionsFertiliser(sentence)) return APPLICATION_CUE.test(sentence) || !PRICE_CUE.test(sentence);
    // In an answer about fertiliser, a rate needs no name: "Two bottle tops for each plant is enough."
    if (AREA_AMOUNT_CUE.test(sentence)) return true;
    // A later sentence may apply it without its name: "Buy DAP from the agro-dealer. Then sprinkle it around the plants."
    return APPLICATION_VERB.test(sentence) && REFERRED_AMOUNT.test(sentence);
  });
}

/**
 * Whether an answer gives advice that must not reach a farmer without claim-level evidence.
 * `language` is the answer's language: only an English answer's fertiliser price talk is let through.
 */
export function isHighImpactAgronomicAdvice(question: string, answer: string, language?: string): boolean {
  const q = question.normalize('NFKC');
  const a = answer.normalize('NFKC');
  const answerText = a.replace(/\b(?:not a verified field diagnosis or locally authorized treatment)\b/iu, '');
  const all = `${q}\n${a}`;
  const intervention = /\b(apply|spray|mix|dose|treat|treatment|lime|inoculat\w*|eradicate|uproot|burn|destroy|remove infected|remove and destroy|cut down|prun\w*|pulvéris\w*|trait\w*|appliqu\w*|mélang\w*|fumig\w*|elimin\w*|arranc\w*|rocí\w*|pulveriz\w*|aplic\w*|mistur\w*|combater|remov\w*)\b/iu.test(answerText) ||
    instructsInputUse(answerText, language) ||
    /(?:ondoa|nyunyiza|tibu|tumia|teketeza|ng'oa|喷洒|施用|治疗|清除|拔除|销毁)/iu.test(answerText);
  const agrochemical = /\b(pesticid\w*|insecticid\w*|fungicid\w*|fongicid\w*|herbicid\w*|acaricid\w*|nematicid\w*|lime)\b/iu.test(all) ||
    mentionsFertiliser(all) || PESTICIDE_PRODUCT.test(all);
  const prescriptiveRate = /\b\d+(?:[.,]\d+)?\s*(?:kg|g|ml|m?l|lit(?:er|re)s?)\s*(?:\/|per|par|por|kwa)\s*(?:ha|hectare|hectárea|acre|ekari|l(?:itre)?|litro|lita|water|maji)\b|\b(?:dose|dosage|application rate|spray volume|mixing rate|pre.harvest interval|re.entry interval)\b/iu.test(a);
  const diseaseTerm = /\b(disease|pest|fung\w*|bacter\w*|virus|blight|rust|wilt|rot|mosaic|larva|insect|crop|plant|soil|nutrient|enfermedad|plaga|maladie|ravageur|maïs|milho|doença|praga|roya|mildiou|necrosis|necrose|ukungu|wadudu|mmea|ugonjwa)\b/iu.test(all) ||
    /(?:magonjwa|kutu|vimelea|wadudu|mimea|病害|病虫害|锈病|枯萎病|腐病|霉病|病毒|真菌|叶斑)/u.test(all);
  const diseaseIntervention = intervention && diseaseTerm;
  const definitiveDiagnosis = /\b(this is|you have|the diagnosis is|the cause is|symptoms show|symptoms indicate|most likely is|has|have|c'est|il s'agit de|vous avez|se trata de|es probable que sea|é provável que seja|isto é|hii ni|unaweza kuwa na)\b/iu.test(answerText) &&
    (/\b(disease|pest|fung\w*|bacter\w*|virus|blight|rust|wilt|rot|mosaic|insect|necrosis|necrose|maladie|ravageur|roya|mildiou|leaf spot|leaf blight|ugonjwa|ukungu)\b/iu.test(answerText) ||
      /(?:magonjwa|kutu|vimelea|wadudu|病害|病虫害|锈病|枯萎病|腐病|霉病|病毒|真菌|叶斑)/u.test(answerText));
  return [prescriptiveRate, intervention && agrochemical, diseaseIntervention, definitiveDiagnosis]
    .some(Boolean);
}

export type ClaimSupportStatus =
  | 'independently_supported'
  | 'single_source_support'
  | 'contested'
  | 'context_only'
  | 'unassessed'
  | 'insufficient';

export interface ScientificClaim {
  id: string;
  text: string;
  highImpact?: boolean;
  jurisdiction?: string;
}

export interface ClaimEvidenceLink {
  claimId: string;
  sourceId: string;
  sourceVersion: string;
  relation: 'supports' | 'contradicts' | 'context';
  directClaimMatch: boolean;
  licencePermitsUse: boolean;
  authority: 'regulator' | 'government_research' | 'peer_reviewed' | 'extension_expert' | 'other';
  independenceKey: string;
  jurisdiction?: string;
  validFrom?: string;
  validTo?: string;
  retrievedAt: string;
  sourceUrl: string;
}

export interface AdjudicatedClaim {
  claimId: string;
  status: ClaimSupportStatus;
  supportingSources: number;
  independentSources: number;
  contradictorySources: number;
  decisionReady: boolean;
  reasons: string[];
}

function validityWindowIncludes(link: ClaimEvidenceLink, now: Date): boolean {
  const validFrom = link.validFrom ? Date.parse(link.validFrom) : null;
  const validTo = link.validTo ? Date.parse(link.validTo) : null;
  return (validFrom === null || (Number.isFinite(validFrom) && validFrom <= now.getTime())) &&
    (validTo === null || (Number.isFinite(validTo) && validTo >= now.getTime()));
}

function isEligibleClaimEvidence(
  claim: ScientificClaim,
  link: ClaimEvidenceLink,
  now: Date,
): boolean {
  if (!link.licencePermitsUse || !link.directClaimMatch) return false;
  if (claim.jurisdiction && (!link.jurisdiction ||
      claim.jurisdiction.toLowerCase() !== link.jurisdiction.toLowerCase())) return false;
  return validityWindowIncludes(link, now);
}

/**
 * Claim support is explicit and claim-specific. Citation count, retrieval similarity, and a
 * valid URL never imply that a document supports the proposition in the answer.
 */
export function adjudicateClaims(
  claims: ScientificClaim[],
  links: ClaimEvidenceLink[],
  now = new Date(),
): AdjudicatedClaim[] {
  return claims.map(claim => {
    const linked = links.filter(link => link.claimId === claim.id);
    const eligible = linked.filter(link => isEligibleClaimEvidence(claim, link, now));
    const supporters = eligible.filter(link => link.relation === 'supports');
    const evidence: ClaimEvidenceTally = {
      linked,
      supporters,
      contradictions: eligible.filter(link => link.relation === 'contradicts'),
      independentKeys: new Set(supporters.map(link => link.independenceKey).filter(Boolean)),
      authoritativeKeys: new Set(
        supporters
          .filter(link => AUTHORITATIVE_SOURCES.includes(link.authority))
          .map(link => link.independenceKey)
          .filter(Boolean),
      ),
    };
    const status = claimStatus(evidence);
    return {
      claimId: claim.id,
      status,
      supportingSources: evidence.supporters.length,
      independentSources: evidence.independentKeys.size,
      contradictorySources: evidence.contradictions.length,
      decisionReady: status === 'independently_supported' ||
        (status === 'single_source_support' && claim.highImpact !== true),
      reasons: claimReasons(evidence),
    };
  });
}

export type ObservationKind =
  | 'field_photo'
  | 'symptom_distribution'
  | 'crop_stage'
  | 'recent_weather'
  | 'soil_test'
  | 'planting_and_input_history'
  | 'laboratory_confirmation'
  | 'extension_visit';

export interface ObservationCandidate {
  kind: ObservationKind;
  title: string;
  request: string;
  expectedInformationGain: number;
  decisionImpact: number;
  farmerEffort: number;
  delayCost: number;
  actionability: number;
  priorityIndex: number;
}

export interface ObservationContext {
  problemType: 'disease_or_pest' | 'soil_or_nutrition' | 'weather_or_water' | 'general';
  risk: 'low' | 'medium' | 'high';
  known: Partial<Record<'photo' | 'distribution' | 'stage' | 'weather' | 'soil_test' | 'history' | 'lab' | 'visit', boolean>>;
}


/** Sources whose support counts as authoritative or expert-reviewed. */
const AUTHORITATIVE_SOURCES: ReadonlyArray<ClaimEvidenceLink['authority']> = ['regulator', 'government_research', 'peer_reviewed', 'extension_expert'];

interface ClaimEvidenceTally {
  linked: ClaimEvidenceLink[];
  contradictions: ClaimEvidenceLink[];
  supporters: ClaimEvidenceLink[];
  independentKeys: Set<ClaimEvidenceLink['independenceKey']>;
  authoritativeKeys: Set<ClaimEvidenceLink['independenceKey']>;
}

/** Why a claim is not (or not fully) supported, in the order they matter. */
function claimReasons({ linked, contradictions, supporters, independentKeys, authoritativeKeys }: ClaimEvidenceTally): string[] {
  const reasons: string[] = [];
  if (contradictions.length) reasons.push('At least one eligible source contradicts the claim.');
  if (linked.some(link => !link.licencePermitsUse)) reasons.push('Some candidate evidence is not licensed for this use.');
  if (linked.some(link => !link.directClaimMatch)) reasons.push('Some citations are contextual and do not directly address the claim.');
  if (!supporters.length) reasons.push('No eligible, claim-specific supporting evidence was supplied.');
  if (supporters.length > 0 && independentKeys.size < 2) reasons.push('Independent corroboration is not established.');
  if (supporters.length > 0 && authoritativeKeys.size === 0) reasons.push('No authoritative or expert-reviewed source supports the claim.');
  return reasons;
}

function claimStatus({ linked, contradictions, supporters, independentKeys, authoritativeKeys }: ClaimEvidenceTally): ClaimSupportStatus {
  if (contradictions.length) return 'contested';
  if (!supporters.length) return linked.length > 0 ? 'context_only' : 'unassessed';
  if (authoritativeKeys.size > 0 && independentKeys.size >= 2) return 'independently_supported';
  return 'single_source_support';
}

/** Convert a case description and explicitly recorded observation kinds into known facts.
 * No natural-language mention is treated as proof that an observation was actually taken. */
export function buildObservationContext(problem: string, recordedKinds: ObservationKind[] = []): ObservationContext {
  const text = problem.normalize('NFKC').toLowerCase();
  const problemType: ObservationContext['problemType'] =
    /\b(fertili[sz]\w*|nutrient|soil ph|soil test|liming|nitrogen|phosphorus|potassium)\b/u.test(text)
      ? 'soil_or_nutrition'
      : /\b(weather|rainfall|drought|dry spell|irrigat\w*|water stress|flood)\b/u.test(text)
        ? 'weather_or_water'
        // Plurals count too: "yellow leaves" or "pests on the cobs" describe a plant-health problem.
        : /\b(diseases?|pests?|symptoms?|leaf|leaves|blights?|rusts?|wilt\w*|rot|rots|rotting|mosaic|fung(?:us|i|al)|virus(?:es)?|insects?|armyworms?|locusts?)\b/u.test(text)
          ? 'disease_or_pest'
          : 'general';
  const known = {
    photo: false, distribution: false, stage: false, weather: false,
    soil_test: false, history: false, lab: false, visit: false,
  };
  const keyForKind: Record<ObservationKind, keyof typeof known> = {
    field_photo: 'photo',
    symptom_distribution: 'distribution',
    crop_stage: 'stage',
    recent_weather: 'weather',
    soil_test: 'soil_test',
    planting_and_input_history: 'history',
    laboratory_confirmation: 'lab',
    extension_visit: 'visit',
  };
  for (const kind of recordedKinds) known[keyForKind[kind]] = true;
  const highRisk = /\b(quarantine|outbreak|locust|lethal|poison|toxic|banned)\b/u.test(text);
  return {
    problemType,
    risk: highRisk ? 'high' : problemType === 'general' ? 'low' : 'medium',
    known,
  };
}

const OBSERVATION_TEMPLATES: Readonly<Record<ObservationKind, Omit<ObservationCandidate, 'priorityIndex'>>> = {
  field_photo: {
    kind: 'field_photo', title: 'Take clear field photos',
    request: 'Take one clear photo of the whole affected plant and close-ups of both sides of the affected leaves.',
    expectedInformationGain: 0.82, decisionImpact: 5, farmerEffort: 1, delayCost: 1, actionability: 0.95,
  },
  symptom_distribution: {
    kind: 'symptom_distribution', title: 'Check how symptoms are spread',
    request: 'Check 10 plants in several parts of the field and note whether symptoms are in patches, along edges, or across the whole field.',
    expectedInformationGain: 0.78, decisionImpact: 4, farmerEffort: 2, delayCost: 1, actionability: 0.9,
  },
  crop_stage: {
    kind: 'crop_stage', title: 'Record crop stage',
    request: 'Record the crop variety, planting date, and current crop stage.',
    expectedInformationGain: 0.66, decisionImpact: 4, farmerEffort: 1, delayCost: 1, actionability: 0.9,
  },
  recent_weather: {
    kind: 'recent_weather', title: 'Record recent rainfall',
    request: 'Record rainfall or irrigation over the last 2 weeks and the date the symptoms or stress began.',
    expectedInformationGain: 0.68, decisionImpact: 4, farmerEffort: 2, delayCost: 1, actionability: 0.85,
  },
  soil_test: {
    kind: 'soil_test', title: 'Obtain a soil test',
    request: 'Use a representative soil sample and a local accredited soil laboratory; do not treat a coarse map estimate as a soil test.',
    expectedInformationGain: 0.9, decisionImpact: 5, farmerEffort: 4, delayCost: 3, actionability: 0.95,
  },
  planting_and_input_history: {
    kind: 'planting_and_input_history', title: 'Record recent field operations',
    request: 'Record the seed or variety, planting date, fertilizer products and rates already applied, and any recent pesticide use.',
    expectedInformationGain: 0.72, decisionImpact: 4, farmerEffort: 2, delayCost: 1, actionability: 0.9,
  },
  laboratory_confirmation: {
    kind: 'laboratory_confirmation', title: 'Request expert or laboratory confirmation',
    request: 'Ask a plant-health extension officer or diagnostic laboratory to confirm the suspected disease before applying a treatment or moving planting material.',
    expectedInformationGain: 0.95, decisionImpact: 5, farmerEffort: 4, delayCost: 3, actionability: 0.9,
  },
  extension_visit: {
    kind: 'extension_visit', title: 'Arrange an extension visit',
    request: 'Arrange an in-field visit by a qualified extension officer for an on-site assessment.',
    expectedInformationGain: 0.88, decisionImpact: 5, farmerEffort: 3, delayCost: 2, actionability: 0.95,
  },
};

function candidate(context: ObservationContext, kind: ObservationKind): ObservationCandidate {
  const value = OBSERVATION_TEMPLATES[kind];
  const riskMultiplier = context.risk === 'high' ? 1.2 : context.risk === 'medium' ? 1 : 0.85;
  // In high-risk disease/pest cases, expert confirmation outranks cheaper observations.
  const escalationMultiplier = context.risk === 'high'
    ? kind === 'laboratory_confirmation' ? 4
      : kind === 'extension_visit' ? 2
        : 1
    : 1;
  const priorityIndex = 100 * value.expectedInformationGain * value.decisionImpact *
    value.actionability * riskMultiplier * escalationMultiplier / (value.farmerEffort + value.delayCost);
  return { ...value, priorityIndex: Number(priorityIndex.toFixed(2)) };
}

/**
 * This is a transparent heuristic priority index, not a calibrated probability or causal
 * value-of-information estimate. No candidate is fabricated when the context has no known gap.
 */
export function rankNextObservations(context: ObservationContext, limit = 3): ObservationCandidate[] {
  // An unexpected problem type is treated as general, as the original if-chain did.
  return (OBSERVATION_GAPS[context.problemType] ?? OBSERVATION_GAPS.general)
    .filter(([, missing]) => missing(context))
    .map(([kind]) => candidate(context, kind))
    .sort((a, b) => b.priorityIndex - a.priorityIndex || a.kind.localeCompare(b.kind))
    .slice(0, Math.max(0, Math.min(5, limit)));
}

/** For each kind of problem, the observations that would help, each with when it is still missing. */
const OBSERVATION_GAPS: Record<ObservationContext['problemType'], Array<[ObservationKind, (context: ObservationContext) => boolean]>> = {
  disease_or_pest: [
    ['field_photo', c => !c.known.photo],
    ['symptom_distribution', c => !c.known.distribution],
    ['crop_stage', c => !c.known.stage],
    ['laboratory_confirmation', c => c.risk === 'high' && !c.known.lab],
    ['extension_visit', c => c.risk === 'high' && !c.known.visit],
    ['planting_and_input_history', c => !c.known.history],
  ],
  soil_or_nutrition: [
    ['soil_test', c => !c.known.soil_test],
    ['planting_and_input_history', c => !c.known.history],
    ['crop_stage', c => !c.known.stage],
  ],
  weather_or_water: [
    ['recent_weather', c => !c.known.weather],
    ['crop_stage', c => !c.known.stage],
    ['symptom_distribution', c => !c.known.distribution],
  ],
  general: [
    ['crop_stage', c => !c.known.stage],
    ['planting_and_input_history', c => !c.known.history],
  ],
};

export interface PreDeliveryInput {
  question: string;
  answer: string;
  /** The answer's language code, when known. */
  language?: string;
  safetyPassed: boolean;
  quarantineAlert: boolean;
  citationCount: number;
  claimEvidence: AdjudicatedClaim[];
  jurisdictionKnown: boolean;
  observationContext: ObservationContext;
}

export interface PreDeliveryDecision {
  status: 'escalate' | 'withhold_prescription' | 'general_guidance' | 'claim_supported';
  allowSpecificAction: boolean;
  requiresHumanReview: boolean;
  rationale: string[];
  nextObservations: ObservationCandidate[];
  /** Hash allows an output receipt to refer to the decision without storing free text twice. */
  decisionHash: string;
}

/**
 * The delivery controller runs after generated text has passed citation-integrity and
 * agronomic-safety screens, and before it is persisted or pushed to the farmer.
 */
export function decidePreDelivery(input: PreDeliveryInput): PreDeliveryDecision {
  const highImpact = isHighImpactAgronomicAdvice(input.question, input.answer, input.language);
  const claimsReady = input.claimEvidence.length > 0 &&
    input.claimEvidence.every(claim => claim.decisionReady);
  let status: PreDeliveryDecision['status'];
  let allowSpecificAction = false;
  let requiresHumanReview = false;
  const rationale: string[] = [];

  if (input.quarantineAlert) {
    status = 'escalate';
    requiresHumanReview = true;
    rationale.push('Potential quarantine or high-consequence plant-health signal requires local authority confirmation.');
  } else if (!input.safetyPassed) {
    status = 'withhold_prescription';
    requiresHumanReview = true;
    rationale.push('The agronomic safety screen flagged the generated answer; specific treatments and rates must not be delivered.');
  } else if (highImpact && (!claimsReady || !input.jurisdictionKnown)) {
    status = 'withhold_prescription';
    requiresHumanReview = true;
    if (!input.jurisdictionKnown) rationale.push('Country or competent jurisdiction is not established.');
    if (!claimsReady) rationale.push('No claim-level, independently corroborated evidence supports the high-impact recommendation.');
  } else if (claimsReady) {
    status = 'claim_supported';
    allowSpecificAction = true;
    rationale.push('Every submitted claim has passed explicit claim-specific evidence adjudication.');
  } else {
    status = 'general_guidance';
    rationale.push(input.citationCount > 0
      ? 'Retrieved citations are not proof that they entail the answer claims.'
      : 'No eligible retrieved source was available; only low-risk general guidance is allowed.');
  }

  const nextObservations = status === 'claim_supported' ? [] : rankNextObservations(input.observationContext, 3);
  const decisionHash = crypto.createHash('sha256').update(JSON.stringify({
    status, allowSpecificAction, requiresHumanReview, rationale,
    observationKinds: nextObservations.map(item => item.kind),
  })).digest('hex');

  return { status, allowSpecificAction, requiresHumanReview, rationale, nextObservations, decisionHash };
}
