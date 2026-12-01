import { query } from '@/services/databaseService';
import { agronomicSafetyGuard } from '@/services/security/agronomicSafetyGuard';
import { readSharedAnswer } from '@/services/chat/shareToken';
import { UUID_REGEX } from '@/utils/uuid';
import { cleanDiagnosisLabel, DIAGNOSIS_STEPS, type DiagnosisStepKey } from '@/shared-api/diagnosisWording';
import type { ShareRef, SharedCard, SharedDiagnosisCard } from '@/shared-api/chatShare';
import type { AuthenticatedRequestUser } from '@/types/rowTypes';

/**
 * Builds the card a share puts into a chat, from the server's own record: the sender's saved
 * photo check, or an answer the server signed for them. Nothing the browser sends ends up
 * on the card except which item it is.
 */

export class ShareError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

/** What a share in a message body may be; anything else is refused. */
export function parseShareRef(value: unknown): ShareRef | null | 'invalid' {
  if (value === undefined || value === null) return null;
  const share = value as { kind?: unknown; id?: unknown; token?: unknown };
  if (share.kind === 'diagnosis' && typeof share.id === 'string' && UUID_REGEX.test(share.id)) return { kind: 'diagnosis', id: share.id };
  if (share.kind === 'answer' && typeof share.token === 'string' && share.token) return { kind: 'answer', token: share.token };
  return 'invalid';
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

/** The card for a saved photo check, read from the report it was saved as. */
export function diagnosisCard(check: SavedCheck, checkedAt: Date | string): SharedDiagnosisCard {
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
    crop: toShare(shortText(check.metadata?.cropType, 60) ?? shortText(check.detectedCrop, 60)),
    cause: likeliest ? toShare(cleanDiagnosisLabel(likeliest.name ?? '')) : null,
    confidence,
    health,
    stepKeys: keys.length > 0 ? keys : OLDER_STEP_KEYS,
    checkedAt: new Date(checkedAt).toISOString(),
  };
}

/**
 * The sender's own photo check, by its report id or its history entry's id. Someone else's,
 * an id that is neither, and a check without a saved result all read as not found.
 */
async function sharedDiagnosis(user: AuthenticatedRequestUser, id: string): Promise<SharedDiagnosisCard> {
  const { rows } = await query<{ content: unknown; generated_by: string | null; created_at: Date | string }>(
    `SELECT r.content, r.generated_by, r.created_at
       FROM reports r
       LEFT JOIN diagnosis_events e ON e.report_id = r.id
      WHERE r.type = 'disease_diagnosis' AND (r.id = $1 OR e.id = $1)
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
  return diagnosisCard(content as SavedCheck, row.created_at);
}

export async function buildSharedCard(user: AuthenticatedRequestUser, share: ShareRef): Promise<SharedCard> {
  if (share.kind === 'diagnosis') return sharedDiagnosis(user, share.id);
  const card = readSharedAnswer(share.token, user.userId);
  if (!card) throw new ShareError('This answer can no longer be shared. Ask the question again to share it.', 404);
  if (agronomicSafetyGuard.scanGeneratedAdvice(`${card.question}\n${card.answer}`).violations.length > 0) {
    throw new ShareError('The safety check flagged this answer, so it cannot be shared in a chat.', 422);
  }
  return card;
}

/** The message text when the sender wrote none. */
export const SHARE_FALLBACK_CONTENT: Record<SharedCard['kind'], string> = {
  diagnosis: 'Shared a photo check',
  answer: 'Shared an answer',
};
