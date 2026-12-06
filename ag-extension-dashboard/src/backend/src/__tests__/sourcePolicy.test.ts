import {
  canIngestForCommercialService,
  canRedistributeSource,
  canTrainModelWithSource,
  sourceUseBlockReason,
} from '@/services/data/sourcePolicy';

const approved = {
  enabled: true, licenseReviewStatus: 'approved', commercialUseAllowed: true,
  modelTrainingAllowed: true, redistributionAllowed: true,
};

describe('agricultural data source licence policy', () => {
  it('requires an approved, enabled, explicitly commercial source', () => {
    expect(canIngestForCommercialService(approved)).toBe(true);
    expect(canIngestForCommercialService({ ...approved, licenseReviewStatus: 'review_required' })).toBe(false);
    expect(canIngestForCommercialService({ ...approved, commercialUseAllowed: null })).toBe(false);
    expect(canIngestForCommercialService({ ...approved, enabled: false })).toBe(false);
  });

  it('separates service use from AI training permission', () => {
    expect(canIngestForCommercialService({ ...approved, modelTrainingAllowed: false })).toBe(true);
    expect(canTrainModelWithSource({ ...approved, modelTrainingAllowed: false })).toBe(false);
    expect(sourceUseBlockReason({ ...approved, modelTrainingAllowed: false }, 'training')).toContain('not authorised');
  });

  it('does not imply redistribution rights from API access', () => {
    expect(canRedistributeSource({ ...approved, redistributionAllowed: false })).toBe(false);
    expect(sourceUseBlockReason({ ...approved, redistributionAllowed: false }, 'redistribution')).toContain('not authorised');
  });

  it('keeps FAOSTAT blocked while its use terms are unreviewed', () => {
    const faostat = {
      enabled: false, licenseReviewStatus: 'review_required', commercialUseAllowed: null,
      modelTrainingAllowed: null, redistributionAllowed: null,
    };
    expect(canIngestForCommercialService(faostat)).toBe(false);
    expect(sourceUseBlockReason(faostat, 'commercial')).toContain('not been approved');
  });
});
