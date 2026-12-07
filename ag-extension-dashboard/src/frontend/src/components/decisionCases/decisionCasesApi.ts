import apiClient from '@/api/client';
import { isAxiosError } from 'axios';

export type CaseStatus = 'open' | 'advised' | 'acted' | 'closed' | 'abandoned';
export type StepKind = 'observation' | 'advice' | 'visit' | 'follow_up' | 'note';
export type ObservationKind =
  | 'field_photo' | 'symptom_distribution' | 'crop_stage' | 'recent_weather'
  | 'soil_test' | 'planting_and_input_history' | 'laboratory_confirmation' | 'extension_visit';

export const STEP_KINDS: StepKind[] = ['observation', 'advice', 'visit', 'follow_up', 'note'];
export const OBSERVATION_KINDS: ObservationKind[] = [
  'field_photo', 'symptom_distribution', 'crop_stage', 'recent_weather',
  'soil_test', 'planting_and_input_history', 'laboratory_confirmation', 'extension_visit',
];

export interface DecisionCase {
  id: string;
  crop: string;
  problem: string;
  status: CaseStatus;
  opened_at: string;
  closed_at: string | null;
  abandoned_reason?: string | null;
}

export interface CaseEvent {
  id: string;
  seq: number;
  kind: string;
  summary: string;
  actor_role: string;
  created_at: string;
  detail: Record<string, unknown> | null;
}

export interface NextCheck {
  /** Usually one of OBSERVATION_KINDS; a newer server may send another. */
  kind: ObservationKind | string;
  title: string;
  request: string;
}

/** Set once the site has said decision cases are off: no farmer page asks again this session. */
let turnedOff = false;

/** The farmer's cases, or null where this site has decision cases turned off. */
export async function casesForFarmer(farmerId: string): Promise<DecisionCase[] | null> {
  if (turnedOff) return null;
  try {
    const { data } = await apiClient.get<{ data: DecisionCase[] }>(`/decision-cases/farmers/${farmerId}`);
    return data.data;
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404 && error.response.data?.code === 'DECISION_CASES_DISABLED') {
      turnedOff = true;
      return null;
    }
    throw error;
  }
}

/** For tests: forget that the site said decision cases are off. */
export function resetDecisionCasesSwitch(): void {
  turnedOff = false;
}

export async function openCase(farmerId: string, body: { crop: string; problem: string }): Promise<DecisionCase> {
  const { data } = await apiClient.post<{ data: DecisionCase }>(`/decision-cases/farmers/${farmerId}`, body);
  return data.data;
}

export async function caseWithSteps(caseId: string): Promise<{ case: DecisionCase; events: CaseEvent[] }> {
  const { data } = await apiClient.get<{ data: { case: DecisionCase; events: CaseEvent[] } }>(`/decision-cases/cases/${caseId}`);
  return data.data;
}

export async function nextChecks(caseId: string): Promise<NextCheck[]> {
  const { data } = await apiClient.get<{ data: { recommendations: NextCheck[] } }>(`/decision-cases/cases/${caseId}/next-observations`);
  return data.data.recommendations;
}

export async function addStep(caseId: string, step: { kind: StepKind; summary: string; observationKind?: ObservationKind }): Promise<void> {
  await apiClient.post(`/decision-cases/cases/${caseId}/events`, {
    kind: step.kind,
    summary: step.summary,
    ...(step.kind === 'observation' && step.observationKind ? { detail: { observationKind: step.observationKind } } : {}),
  });
}

export async function closeWithoutOutcome(caseId: string, reason: string): Promise<void> {
  await apiClient.post(`/decision-cases/cases/${caseId}/abandon`, { reason });
}
