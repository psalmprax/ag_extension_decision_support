import type { DiagnosisStepKey } from './diagnosisWording';

/**
 * Sharing into a farmer–officer chat. The browser says only which item to share; the server
 * builds the card from its own record, so a card cannot be edited or made up on the way.
 */

/** What is being shared: a saved photo check, or an answer the server signed when it gave it. */
export type ShareRef =
  | { kind: 'diagnosis'; id: string }
  | { kind: 'answer'; token: string };

/** A photo check, as the card in the chat shows it. */
export interface SharedDiagnosisCard {
  kind: 'diagnosis';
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

export type SharedCard = SharedDiagnosisCard | SharedAnswerCard;

/** The longest question and answer a shared card carries. */
export const SHARED_QUESTION_MAX = 300;
export const SHARED_ANSWER_MAX = 2000;
/** The most sources a shared card lists. */
export const SHARED_SOURCES_MAX = 6;
