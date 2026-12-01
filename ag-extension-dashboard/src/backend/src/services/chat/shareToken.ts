import { createHmac } from 'crypto';
import { config } from '@/config';
import { safeEqual } from '@/utils/safeEqual';
import {
  SHARED_ANSWER_MAX,
  SHARED_QUESTION_MAX,
  SHARED_SOURCES_MAX,
  type SharedAnswerCard,
  type SharedSource,
} from '@/shared-api/chatShare';

/**
 * A Knowledge or AI agronomist answer, signed by the server when it gives it, so the person
 * who asked can share it into a chat later. Not a session token: it carries no permission and
 * is checked only by the share route, with its own key.
 */

/** How long after the answer it can still be shared. */
const SHARE_TOKEN_DAYS = 7;
/** Larger tokens are refused before any parsing. */
const MAX_TOKEN_LENGTH = 16_000;

interface SignedAnswer {
  v: 1;
  uid: string;
  card: SharedAnswerCard;
}

const sign = (body: string): string =>
  createHmac('sha256', config.jwt.secret).update(`chat-share-v1:${body}`).digest('base64url');

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** Only plain web links reach a farmer's screen. */
const webUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
};

export interface AnswerToSign {
  from: SharedAnswerCard['from'];
  question: string;
  answer: string;
  sources: Array<{ title?: unknown; url?: unknown }>;
  basis: SharedAnswerCard['basis'];
  /** The language the answer was written in. */
  language?: string;
}

/** Sign an answer for the person it was given to. */
export function signAnswerForSharing(userId: string, answer: AnswerToSign, now = new Date()): string {
  const sources: SharedSource[] = answer.sources
    .filter(source => typeof source.title === 'string' && source.title.trim())
    .slice(0, SHARED_SOURCES_MAX)
    .map((source, index) => ({ n: index + 1, title: clip(String(source.title).trim(), 200), url: webUrl(source.url) }));
  const signed: SignedAnswer = {
    v: 1,
    uid: userId,
    card: {
      kind: 'answer',
      from: answer.from,
      question: clip(answer.question.trim(), SHARED_QUESTION_MAX),
      answer: clip(answer.answer.trim(), SHARED_ANSWER_MAX),
      sources,
      basis: answer.basis,
      language: /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(answer.language ?? '') ? answer.language as string : 'en',
      answeredAt: now.toISOString(),
    },
  };
  const body = Buffer.from(JSON.stringify(signed)).toString('base64url');
  return `${body}.${sign(body)}`;
}

/**
 * The card in a token, if the server signed it for this person in the last week. Anything
 * else (another person's, expired, altered or malformed) is null.
 */
export function readSharedAnswer(token: unknown, userId: string, now = new Date()): SharedAnswerCard | null {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) return null;
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined || !safeEqual(signature, sign(body))) return null;
  let signed: SignedAnswer;
  try {
    signed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SignedAnswer;
  } catch {
    return null;
  }
  if (signed?.v !== 1 || signed.uid !== userId || signed.card?.kind !== 'answer') return null;
  const age = now.getTime() - Date.parse(signed.card.answeredAt);
  if (!Number.isFinite(age) || age < 0 || age > SHARE_TOKEN_DAYS * 24 * 60 * 60 * 1000) return null;
  return signed.card;
}
