import { eligibleForEvaluation, eligibleForTraining } from '@/services/diagnosisTests/datasetPolicy';

const approved = {
  reviewStatus: 'approved', commercialUseAllowed: true, evaluationAllowed: true,
  modelTrainingAllowed: true, consentStatus: 'granted', split: 'test', hasAcceptedAnnotation: true,
};

describe('diagnosis dataset eligibility', () => {
  it('requires review, commercial permission, consent, test split, and an accepted annotation', () => {
    expect(eligibleForEvaluation(approved)).toBe(true);
    expect(eligibleForEvaluation({ ...approved, reviewStatus: 'pending' })).toBe(false);
    expect(eligibleForEvaluation({ ...approved, commercialUseAllowed: false })).toBe(false);
    expect(eligibleForEvaluation({ ...approved, consentStatus: 'withdrawn' })).toBe(false);
    expect(eligibleForEvaluation({ ...approved, split: 'train' })).toBe(false);
    expect(eligibleForEvaluation({ ...approved, hasAcceptedAnnotation: false })).toBe(false);
  });

  it('requires training permission and a train split', () => {
    expect(eligibleForTraining(approved)).toBe(false);
    expect(eligibleForTraining({ ...approved, split: 'train' })).toBe(true);
    expect(eligibleForTraining({ ...approved, split: 'train', modelTrainingAllowed: false })).toBe(false);
  });
});
