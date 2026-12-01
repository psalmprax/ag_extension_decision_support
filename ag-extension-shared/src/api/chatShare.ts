import type { DiagnosisStepKey } from './diagnosisWording';

/**
 * Sharing into a farmer–officer chat. The browser says only which item to share; the server
 * builds the card from its own record, so a card cannot be edited or made up on the way.
 */

/**
 * What is being shared: a saved photo or symptom check, an answer the server signed when it gave
 * it, a Knowledge guide (by the guide or by one of its passages, as answers cite them), an alert
 * or a visit about the chat's farmer, that farmer's field conditions (built when shared), or a
 * place the sender marked.
 */
export type ShareRef =
  | { kind: 'diagnosis'; id: string }
  | { kind: 'answer'; token: string }
  | { kind: 'guide'; id: string }
  | { kind: 'alert'; id: string }
  | { kind: 'conditions' }
  | { kind: 'visit'; id: string }
  | { kind: 'location'; lat: number; lng: number; accuracy?: number | null };

/** A photo or symptom check, as the card in the chat shows it. */
export interface SharedDiagnosisCard {
  kind: 'diagnosis';
  /** What the check looked at; cards from before symptom checks could be shared have none (photo). */
  source?: 'photo' | 'symptoms';
  crop: string | null;
  /** The likeliest cause, or null when the check named none. */
  cause: string | null;
  /** 0–1. */
  confidence: number | null;
  health: 'healthy' | 'stressed' | 'diseased' | 'unknown';
  /** All the check's steps; a farmer reading the card sees the farmer's version of them. */
  stepKeys: DiagnosisStepKey[];
  checkedAt: string;
}

/** One source of a shared answer; `n` matches the answer's [n] markers. */
export interface SharedSource {
  n: number;
  title: string;
  url: string | null;
}

/** A Knowledge or AI agronomist answer, as the card in the chat shows it. */
export interface SharedAnswerCard {
  kind: 'answer';
  from: 'knowledge' | 'ai_agronomist';
  question: string;
  answer: string;
  sources: SharedSource[];
  /** sources: based on the sources listed; general: general guidance, not checked against a source. */
  basis: 'sources' | 'general';
  /** The language the answer was written in, so a reader in another language gets a translation. */
  language: string;
  answeredAt: string;
}

/** An alert about the chat's farmer, as facts the card words for the reader (no staff notes). */
export interface SharedAlertCard {
  kind: 'alert';
  alertType: 'crop_stress' | 'outbreak' | 'weather' | 'harvest_rain' | 'other';
  severity: 'low' | 'medium' | 'high' | 'critical' | null;
  issuedAt: string;
  place: string | null;
  crop: string | null;
  /** outbreak: the reported cause. */
  disease: string | null;
  /** crop_stress: the farmer's field, and whether rain was below average too. */
  field: string | null;
  lessRain: boolean;
  /** weather and harvest_rain: the forecast day (YYYY-MM-DD), what is expected and how much rain. */
  date: string | null;
  harvestDate: string | null;
  condition: string | null;
  rainMm: number | null;
  /** other: the alert's own words, when they were written for farmers. */
  headline: string | null;
}

/** The chat's farmer's field conditions when shared: the forecast and modelled soil readings. */
export interface SharedConditionsCard {
  kind: 'conditions';
  place: string | null;
  builtAt: string;
  /** Modelled for the farm's location, not measured on it; null when the farm has no location. */
  soil: { moisturePct: number | null; temperatureC: number | null; fetchedAt: string } | null;
  /** The next days; empty when no forecast could be had. */
  forecast: Array<{ date: string; condition: string; minC: number; maxC: number; rainMm: number | null }>;
  forecastSource: string | null;
}

/** A visit with the chat's farmer: when, what kind, and where it stands. */
export interface SharedVisitCard {
  kind: 'visit';
  scheduledAt: string | null;
  visitType: string;
  status: string;
  completedAt: string | null;
  followUpDate: string | null;
}

/** A Knowledge guide: what it is and where it comes from, not the whole text. */
export interface SharedGuideCard {
  kind: 'guide';
  title: string;
  /** The guide's own summary, or its opening, as plain text. */
  summary: string;
  category: string | null;
  crops: string[];
  /** Where the guide was written for. */
  regions: string[];
  /** Who published it. */
  source: string | null;
  /** The publisher's page, when it is a web address. */
  sourceUrl: string | null;
}

/** A place the sender marked, such as where in the field a problem is. */
export interface SharedLocationCard {
  kind: 'location';
  lat: number;
  lng: number;
  /** How far off the phone's position may be, in metres. */
  accuracyM: number | null;
  sharedAt: string;
}

export type SharedCard =
  | SharedDiagnosisCard
  | SharedAnswerCard
  | SharedGuideCard
  | SharedAlertCard
  | SharedConditionsCard
  | SharedVisitCard
  | SharedLocationCard;

/** The longest question and answer a shared card carries. */
export const SHARED_QUESTION_MAX = 300;
export const SHARED_ANSWER_MAX = 2000;
/** The longest guide summary a shared card carries. */
export const SHARED_GUIDE_SUMMARY_MAX = 600;
/** The most sources a shared card lists. */
export const SHARED_SOURCES_MAX = 6;
