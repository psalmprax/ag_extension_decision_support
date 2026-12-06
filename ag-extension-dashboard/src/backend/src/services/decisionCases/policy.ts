export type DecisionCaseStatus = 'open' | 'advised' | 'acted' | 'closed' | 'abandoned';
export type DecisionEventKind =
  | 'observation' | 'diagnosis' | 'advice' | 'review' | 'visit'
  | 'follow_up' | 'action' | 'outcome' | 'note' | 'abandoned';

export interface CaseTransition {
  status: DecisionCaseStatus;
  outcomeGrade?: number;
  abandonedReason?: string;
  closed: boolean;
}

/** Pure lifecycle rules shared by the API and its tests. */
export function transitionDecisionCase(
  current: DecisionCaseStatus,
  kind: DecisionEventKind,
  detail: Record<string, unknown> = {},
): CaseTransition {
  if (current === 'closed' || current === 'abandoned') {
    throw new Error('This decision case is already closed');
  }
  if (kind === 'advice') return { status: 'advised', closed: false };
  if (kind === 'action') return { status: 'acted', closed: false };
  if (kind === 'outcome') {
    const grade = Number(detail.outcomeGrade);
    if (!Number.isInteger(grade) || grade < 1 || grade > 4) {
      throw new Error('An outcome event requires outcomeGrade 1 (worse) through 4 (resolved)');
    }
    return { status: 'closed', outcomeGrade: grade, closed: true };
  }
  if (kind === 'abandoned') {
    const reason = typeof detail.reason === 'string' ? detail.reason.trim() : '';
    if (!reason || reason.length > 300) {
      throw new Error('An abandoned case requires a reason of 1–300 characters');
    }
    return { status: 'abandoned', abandonedReason: reason, closed: true };
  }
  return { status: current, closed: false };
}
