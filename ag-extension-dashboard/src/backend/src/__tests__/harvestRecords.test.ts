import { harvestRecords } from '@/shared-api/farmer';

describe('harvest records read from a farmer', () => {
  it('reads the shape the farmer API stores, keeping the stored field', () => {
    expect(harvestRecords([{ season: '2025-long-rains', crop: 'maize', yieldTonesPerHa: 4 }]))
      .toEqual([{ month: '2025-long-rains', yield: 4, crop: 'maize' }]);
  });

  it('reads the shape the seed data stores', () => {
    expect(harvestRecords([{ month: 'Jan', yield: 3.6 }, { month: 'Feb', yield: '3.9' }]))
      .toEqual([{ month: 'Jan', yield: 3.6 }, { month: 'Feb', yield: 3.9 }]);
  });

  it('keeps both shapes in one history in their stored order', () => {
    expect(harvestRecords([{ month: 'Jan', yield: 3.6 }, { season: '2026-short-rains', crop: 'beans', yieldTonesPerHa: 1.2 }]).map(r => r.yield))
      .toEqual([3.6, 1.2]);
  });

  it('drops records with no usable figure or date, and anything that is not a list', () => {
    expect(harvestRecords([{ season: '2025', yieldTonesPerHa: -1 }, { yield: 2 }, null, 'x', { month: 'Mar', yield: Number.NaN }])).toEqual([]);
    expect(harvestRecords(null)).toEqual([]);
    expect(harvestRecords({ month: 'Jan', yield: 3 })).toEqual([]);
  });
});
