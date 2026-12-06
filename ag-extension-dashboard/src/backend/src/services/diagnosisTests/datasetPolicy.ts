export interface DatasetEligibility {
  reviewStatus: string;
  commercialUseAllowed: boolean;
  evaluationAllowed: boolean;
  modelTrainingAllowed: boolean;
  consentStatus: string;
  split: string;
  hasAcceptedAnnotation: boolean;
}

export function eligibleForEvaluation(asset: DatasetEligibility): boolean {
  return asset.reviewStatus === 'approved'
    && asset.commercialUseAllowed
    && asset.evaluationAllowed
    && ['granted', 'not_required'].includes(asset.consentStatus)
    && asset.split === 'test'
    && asset.hasAcceptedAnnotation;
}

export function eligibleForTraining(asset: DatasetEligibility): boolean {
  return asset.reviewStatus === 'approved'
    && asset.commercialUseAllowed
    && asset.modelTrainingAllowed
    && ['granted', 'not_required'].includes(asset.consentStatus)
    && asset.split === 'train'
    && asset.hasAcceptedAnnotation;
}
