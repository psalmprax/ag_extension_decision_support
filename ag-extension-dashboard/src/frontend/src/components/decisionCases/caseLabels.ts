import type { CaseStatus, ObservationKind, StepKind } from './decisionCasesApi';

type T = (key: string, options?: Record<string, unknown>) => string;

export const statusLabel = (status: CaseStatus, t: T): string => ({
  open: t('decision_case_status_open', { defaultValue: 'Open' }),
  advised: t('decision_case_status_advised', { defaultValue: 'Advice given' }),
  acted: t('decision_case_status_acted', { defaultValue: 'Acted on' }),
  closed: t('decision_case_status_closed', { defaultValue: 'Closed' }),
  abandoned: t('decision_case_status_abandoned', { defaultValue: 'Closed without an outcome' }),
}[status]);

export const stepLabel = (kind: string, t: T): string => ({
  opened: t('decision_case_step_opened', { defaultValue: 'Opened' }),
  observation: t('decision_case_step_observation', { defaultValue: 'Observation' }),
  advice: t('decision_case_step_advice', { defaultValue: 'Advice given' }),
  visit: t('decision_case_step_visit', { defaultValue: 'Visit' }),
  follow_up: t('decision_case_step_follow_up', { defaultValue: 'Follow-up' }),
  note: t('decision_case_step_note', { defaultValue: 'Note' }),
  diagnosis: t('decision_case_step_diagnosis', { defaultValue: 'Diagnosis' }),
  review: t('decision_case_step_review', { defaultValue: 'Review' }),
  outcome: t('decision_case_step_outcome', { defaultValue: 'Outcome' }),
  abandoned: t('decision_case_step_abandoned', { defaultValue: 'Closed without an outcome' }),
} as Record<StepKind | 'opened' | 'outcome' | 'abandoned' | 'diagnosis' | 'review', string>)[kind as StepKind] ?? kind;

/**
 * What each field check asks for, in the reader's language (the server sends English). A kind this
 * screen does not know yet keeps the server's own words.
 */
export const checkLabel = (kind: string, t: T, fallback?: { title: string; request: string }): { title: string; request: string } =>
  (CHECKS(t) as Record<string, { title: string; request: string }>)[kind] ?? fallback ?? { title: kind, request: '' };

const CHECKS = (t: T): Record<ObservationKind, { title: string; request: string }> => ({
  field_photo: {
    title: t('decision_check_field_photo', { defaultValue: 'Take clear field photos' }),
    request: t('decision_check_field_photo_request', { defaultValue: 'One clear photo of the whole affected plant, and close-ups of both sides of the affected leaves.' }),
  },
  symptom_distribution: {
    title: t('decision_check_symptom_distribution', { defaultValue: 'Check how the symptoms are spread' }),
    request: t('decision_check_symptom_distribution_request', { defaultValue: 'Check 10 plants in several parts of the field: are the symptoms in patches, along the edges, or everywhere?' }),
  },
  crop_stage: {
    title: t('decision_check_crop_stage', { defaultValue: 'Record the crop stage' }),
    request: t('decision_check_crop_stage_request', { defaultValue: 'The variety, the planting date and the crop stage now.' }),
  },
  recent_weather: {
    title: t('decision_check_recent_weather', { defaultValue: 'Record recent rain' }),
    request: t('decision_check_recent_weather_request', { defaultValue: 'Rain or irrigation over the last 2 weeks, and the date the symptoms began.' }),
  },
  soil_test: {
    title: t('decision_check_soil_test', { defaultValue: 'Get a soil test' }),
    request: t('decision_check_soil_test_request', { defaultValue: 'A representative sample tested by an accredited laboratory, not an estimate from a map.' }),
  },
  planting_and_input_history: {
    title: t('decision_check_input_history', { defaultValue: 'Record recent field work' }),
    request: t('decision_check_input_history_request', { defaultValue: 'The seed, the planting date, any fertiliser already applied and any recent pesticide use.' }),
  },
  laboratory_confirmation: {
    title: t('decision_check_lab', { defaultValue: 'Get a laboratory confirmation' }),
    request: t('decision_check_lab_request', { defaultValue: 'Send a sample to a plant clinic or laboratory to confirm the cause.' }),
  },
  extension_visit: {
    title: t('decision_check_visit', { defaultValue: 'Visit the field' }),
    request: t('decision_check_visit_request', { defaultValue: 'See the field yourself and record what you find.' }),
  },
});
