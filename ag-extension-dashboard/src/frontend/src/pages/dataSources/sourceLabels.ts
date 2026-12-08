import type { DataSource, DecisionScale, SourceUse } from './dataSourcesApi';

type Translate = (key: string, options?: Record<string, unknown>) => string;

const USE_LABELS: Record<SourceUse, [string, string]> = {
  commercial_service: ['data_source_use_commercial_service', 'Show in the paid service'],
  advisory_context: ['data_source_use_advisory_context', 'Use in advisory answers'],
  local_farm_decision: ['data_source_use_local_farm_decision', 'Inform a decision for one farm'],
  model_training: ['data_source_use_model_training', 'Train models'],
  persistent_storage: ['data_source_use_persistent_storage', 'Store copies'],
  redistribution: ['data_source_use_redistribution', 'Pass it on to others'],
};

const SCALE_LABELS: Record<DecisionScale, [string, string]> = {
  farm: ['data_source_scale_farm', 'One farm'],
  regional: ['data_source_scale_regional', 'A region'],
  national: ['data_source_scale_national', 'A country'],
  research_only: ['data_source_scale_research_only', 'Research only'],
};

export const sourceUseLabel = (use: SourceUse, t: Translate): string => t(USE_LABELS[use][0], { defaultValue: USE_LABELS[use][1] });

export const scaleLabel = (scale: DecisionScale, t: Translate): string => t(SCALE_LABELS[scale][0], { defaultValue: SCALE_LABELS[scale][1] });

/** The newest recorded version's standing, in words; an active one past its expiry date has expired. */
export function recordStatus(latest: NonNullable<DataSource['latest']>, t: Translate): string {
  if (latest.status === 'active' && latest.expiresAt && new Date(latest.expiresAt).getTime() <= Date.now()) {
    return t('data_source_status_expired', { defaultValue: 'Expired' });
  }
  // A version recorded without the terms checked, or with no use ticked, permits nothing.
  if (latest.status === 'active' && (!latest.rightsVerified || latest.permittedUses.length === 0)) {
    return t('data_source_status_no_use', { defaultValue: 'Recorded, but permits no use' });
  }
  if (latest.status === 'active') return t('data_source_status_active', { defaultValue: 'In force' });
  if (latest.status === 'revoked') return t('data_source_status_revoked', { defaultValue: 'Revoked' });
  return t('data_source_status_superseded', { defaultValue: 'Replaced by a newer version' });
}
