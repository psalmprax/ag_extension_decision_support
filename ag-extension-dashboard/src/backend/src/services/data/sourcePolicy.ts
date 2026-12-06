export interface DataSourcePermissions {
  enabled: boolean;
  licenseReviewStatus: string;
  commercialUseAllowed: boolean | null;
  modelTrainingAllowed: boolean | null;
  redistributionAllowed: boolean | null;
}

export function canIngestForCommercialService(source: DataSourcePermissions): boolean {
  return source.enabled === true && source.licenseReviewStatus === 'approved' && source.commercialUseAllowed === true;
}

export function canTrainModelWithSource(source: DataSourcePermissions): boolean {
  return canIngestForCommercialService(source) && source.modelTrainingAllowed === true;
}

export function canRedistributeSource(source: DataSourcePermissions): boolean {
  return source.licenseReviewStatus === 'approved' && source.redistributionAllowed === true;
}

export function sourceUseBlockReason(source: DataSourcePermissions, use: 'commercial' | 'training' | 'redistribution'): string | null {
  if (source.licenseReviewStatus !== 'approved') return 'Licence has not been approved for this source';
  if (use === 'commercial' && source.commercialUseAllowed !== true) return 'Commercial use is not authorised';
  if (use === 'training' && !canTrainModelWithSource(source)) return 'AI model training is not authorised';
  if (use === 'redistribution' && !canRedistributeSource(source)) return 'Redistribution is not authorised';
  if (use === 'commercial' && !source.enabled) return 'Source ingestion is disabled';
  return null;
}
