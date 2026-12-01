import { query } from '@/services/databaseService';
import { agronomicSafetyGuard } from '@/services/security/agronomicSafetyGuard';
import { readSharedAnswer } from '@/services/chat/shareToken';
import { UUID_REGEX } from '@/utils/uuid';
import { cleanDiagnosisLabel, DIAGNOSIS_STEPS, type DiagnosisStepKey } from '@/shared-api/diagnosisWording';
import type { ShareRef, SharedCard, SharedDiagnosisCard } from '@/shared-api/chatShare';
import { sharedAlert, sharedConditions, sharedLocation, sharedVisit } from '@/services/chat/sharedFarmCards';
import { ShareError } from '@/services/chat/shareError';
import { sharedGuide } from '@/services/chat/sharedGuideCard';
import type { AuthenticatedRequestUser } from '@/types/rowTypes';

/**
 * Builds the card a share puts into a chat, from the server's own record: the sender's saved
 * photo or symptom check, an answer the server signed for them, a Knowledge guide, or an
 * alert, a visit or the field conditions of the chat's own farmer. Nothing the browser sends ends up on the card
 * except which item it is (and, for a marked place, its checked coordinates).
 */

export { ShareError };

const isId = (value: unknown): value is string => typeof value === 'string' && UUID_REGEX.test(value);
/** A guide's id, or one of its passages' ids (which are not always UUIDs). */
const isGuideId = (value: unknown): value is string => typeof value === 'string' && /^[\w:.-]{1,200}$/.test(value);
const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/** What a share in a message body may be; anything else is refused. */
export function parseShareRef(value: unknown): ShareRef | null | 'invalid' {
  if (value === undefined || value === null) return null;
  const share = value as { kind?: unknown; id?: unknown; token?: unknown; lat?: unknown; lng?: unknown; accuracy?: unknown };
  switch (share.kind) {
    case 'diagnosis':
    case 'alert':
    case 'visit':
      return isId(share.id) ? { kind: share.kind, id: share.id } : 'invalid';
    case 'answer':
      return typeof share.token === 'string' && share.token ? { kind: 'answer', token: share.token } : 'invalid';
    case 'guide':
      return isGuideId(share.id) ? { kind: 'guide', id: share.id } : 'invalid';
    case 'conditions':
      return { kind: 'conditions' };
    case 'location':
      if (!inRange(share.lat, -90, 90) || !inRange(share.lng, -180, 180)) return 'invalid';
      if (share.accuracy !== undefined && share.accuracy !== null && !inRange(share.accuracy, 0, 100_000)) return 'invalid';
      return { kind: 'location', lat: share.lat, lng: share.lng, accuracy: share.accuracy ?? null };
    default:
      return 'invalid';
  }
}

/** Older photo checks were saved before steps had keys; they showed these. */
const OLDER_STEP_KEYS: DiagnosisStepKey[] = ['monitor', 'do_not_move', 'record', 'no_product_from_photo'];
const HEALTH = new Set<SharedDiagnosisCard['health']>(['healthy', 'stressed', 'diseased', 'unknown']);

const isStepKey = (key: unknown): key is DiagnosisStepKey => typeof key === 'string' && Object.prototype.hasOwnProperty.call(DIAGNOSIS_STEPS, key);
const shortText = (value: unknown, max: number): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && text.length <= max ? text : null;
};
const toShare = (text: string | null): string | null =>
  text && agronomicSafetyGuard.scanGeneratedAdvice(text).violations.length === 0 ? text : null;

interface SavedCheck {
  overallHealth?: unknown;
  detectedCrop?: unknown;
  stepKeys?: unknown;
  diseases?: Array<{ disease?: unknown; confidence?: unknown }>;
  metadata?: { cropType?: unknown };
}

/** The card for a saved photo or symptom check, read from the report it was saved as. */
export function diagnosisCard(check: SavedCheck, checkedAt: Date | string, source: SharedDiagnosisCard['source'] = 'photo'): SharedDiagnosisCard {
  const diseases = Array.isArray(check.diseases) ? check.diseases : [];
  const scored = diseases
    .map(disease => ({ name: shortText(disease?.disease, 150), confidence: Number(disease?.confidence) }))
    .filter(disease => disease.name)
    .map(disease => ({ ...disease, confidence: Number.isFinite(disease.confidence) ? disease.confidence : 0 }))
    .sort((a, b) => b.confidence - a.confidence);
  const likeliest = scored[0];
  const keys = Array.isArray(check.stepKeys) ? check.stepKeys.filter(isStepKey) : [];
  const health = HEALTH.has(check.overallHealth as SharedDiagnosisCard['health']) ? check.overallHealth as SharedDiagnosisCard['health'] : 'unknown';
  const confidence = likeliest ? Math.min(1, Math.max(0, likeliest.confidence > 1 ? likeliest.confidence / 100 : likeliest.confidence)) : null;
  return {
    kind: 'diagnosis',
    source,
    crop: toShare(shortText(check.metadata?.cropType, 60) ?? shortText(check.detectedCrop, 60)),
    cause: likeliest ? toShare(cleanDiagnosisLabel(likeliest.name ?? '')) : null,
    confidence,
    health,
    stepKeys: keys.length > 0 ? keys : OLDER_STEP_KEYS,
    checkedAt: new Date(checkedAt).toISOString(),
  };
}

/**
 * The sender's own photo or symptom check, by its report id or its history entry's id. Someone
 * else's, an id that is neither, and a check without a saved result all read as not found.
 */
async function sharedDiagnosis(user: AuthenticatedRequestUser, id: string): Promise<SharedDiagnosisCard> {
  const { rows } = await query<{ type: string; content: unknown; generated_by: string | null; created_at: Date | string }>(
    `SELECT r.type, r.content, r.generated_by, r.created_at
       FROM reports r
       LEFT JOIN diagnosis_events e ON e.report_id = r.id
      WHERE r.type IN ('disease_diagnosis', 'symptom_diagnosis') AND (r.id = $1 OR e.id = $1)
      LIMIT 1`,
    [id],
  );
  const row = rows[0];
  if (!row || (row.generated_by !== user.userId && user.role !== 'admin')) {
    throw new ShareError('There is no saved photo check to share', 404);
  }
  let content: unknown = row.content;
  if (typeof content === 'string') {
    try {
      content = JSON.parse(content);
    } catch {
      throw new ShareError('This photo check cannot be shared', 422);
    }
  }
  if (!content || typeof content !== 'object') throw new ShareError('This photo check cannot be shared', 422);
  return diagnosisCard(content as SavedCheck, row.created_at, row.type === 'symptom_diagnosis' ? 'symptoms' : 'photo');
}

/**
 * The card for a share into the chat of `farmerId` (the chat's own farmer): alerts, visits and
 * field conditions are always that farmer's, never another's.
 */
export async function buildSharedCard(user: AuthenticatedRequestUser, share: ShareRef, farmerId: string): Promise<SharedCard> {
  switch (share.kind) {
    case 'diagnosis': return sharedDiagnosis(user, share.id);
    case 'answer': return sharedAnswer(user, share.token);
    case 'guide': return sharedGuide(share.id);
    case 'alert': return sharedAlert(share.id, farmerId);
    case 'visit': return sharedVisit(share.id, farmerId);
    case 'conditions': return sharedConditions(farmerId);
    case 'location': return sharedLocation(share);
  }
}

function sharedAnswer(user: AuthenticatedRequestUser, token: string): SharedCard {
  const card = readSharedAnswer(token, user.userId);
  if (!card) throw new ShareError('This answer can no longer be shared. Ask the question again to share it.', 404);
  if (agronomicSafetyGuard.scanGeneratedAdvice(`${card.question}\n${card.answer}`).violations.length > 0) {
    throw new ShareError('The safety check flagged this answer, so it cannot be shared in a chat.', 422);
  }
  return card;
}

const FALLBACK_CONTENT: Record<Exclude<SharedCard['kind'], 'diagnosis'>, string> = {
  answer: 'Shared an answer',
  guide: 'Shared a guide',
  alert: 'Shared an alert',
  conditions: 'Shared field conditions',
  visit: 'Shared a visit',
  location: 'Shared a place',
};

/** The message text when the sender wrote none: it is what previews and SMS show. */
export function shareFallbackContent(card: SharedCard): string {
  if (card.kind === 'diagnosis') return card.source === 'symptoms' ? 'Shared a symptom check' : 'Shared a photo check';
  return FALLBACK_CONTENT[card.kind];
}
