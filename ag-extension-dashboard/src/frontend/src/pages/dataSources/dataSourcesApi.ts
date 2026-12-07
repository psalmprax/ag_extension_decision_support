import apiClient from '@/api/client';

export type SourceUse =
  | 'commercial_service' | 'advisory_context' | 'local_farm_decision'
  | 'model_training' | 'persistent_storage' | 'redistribution';

export const SOURCE_USES: SourceUse[] = [
  'commercial_service', 'advisory_context', 'local_farm_decision', 'model_training', 'persistent_storage', 'redistribution',
];

export type DecisionScale = 'farm' | 'regional' | 'national' | 'research_only';
export const DECISION_SCALES: DecisionScale[] = ['farm', 'regional', 'national', 'research_only'];

/** One data source, with the decision each use gets right now (the same check the features make). */
export interface DataSource {
  id: string;
  name: string;
  licence: string;
  licenceUrl: string;
  sourceUrl: string;
  attribution: string;
  maximumDecisionScale: DecisionScale;
  uses: Array<{ use: SourceUse; allowed: boolean; reason: string }>;
  latest: {
    productVersion: string;
    status: 'active' | 'superseded' | 'revoked';
    reviewedAt: string;
    expiresAt: string | null;
    publisherPermissionReference: string;
    rightsVerified: boolean;
    permittedUses: string[];
  } | null;
  versions: number;
}

/** What an administrator records: the publisher's terms for one exact product version. */
export interface RightsRecord {
  sourceId: string;
  sourceName: string;
  productVersion: string;
  licence: string;
  licenceUrl: string;
  sourceUrl: string;
  publisherPermissionReference: string;
  rightsVerified: boolean;
  permittedUses: SourceUse[];
  attribution: string;
  restrictions: string[];
  maximumDecisionScale: DecisionScale;
  reviewNotes: string;
  expiresAt: string | null;
}

export async function fetchDataSources(): Promise<DataSource[]> {
  const response = await apiClient.get<{ success: boolean; data: DataSource[] }>('/data-source-policies/sources');
  return response.data.data;
}

export async function recordRights(record: RightsRecord): Promise<void> {
  await apiClient.post('/data-source-policies/policies', record);
}

export async function revokeRights(sourceId: string): Promise<void> {
  await apiClient.post(`/data-source-policies/policies/${encodeURIComponent(sourceId)}/revoke`);
}
