jest.mock('@/services/databaseService', () => ({
  getPool: jest.fn(),
  query: jest.fn(),
}));

import { getPool, query } from '@/services/databaseService';
import { assessSourceUseWithRegistry } from '@/services/dataSourceRegistryService';

const mockPool = getPool as jest.Mock;
const mockQuery = query as jest.Mock;

const currentPolicy = {
  source_id: 'chirps3',
  source_name: 'CHIRPS v3 Africa monthly',
  product_version: '3.0-monthly-africa',
  licence: 'CC BY 4.0',
  licence_url: 'https://creativecommons.org/licenses/by/4.0/',
  source_url: 'https://data.chc.ucsb.edu/products/CHIRPS/v3.0/monthly/africa/tifs/',
  publisher_permission_reference: 'https://chc.ucsb.edu/data/chirps3',
  rights_verified: true,
  permitted_uses: ['advisory_context', 'commercial_service'],
  attribution: 'CHIRPS v3, Climate Hazards Center, UCSB; CC BY 4.0.',
  restrictions: ['Regional estimate only.'],
  maximum_decision_scale: 'regional' as const,
  review_notes: 'Reviewed the publisher dataset page and the applicable CC BY 4.0 licence.',
  reviewed_by: '00000000-0000-4000-8000-000000000001',
  reviewed_at: new Date('2026-12-06T00:00:00.000Z'),
  expires_at: null,
  status: 'active' as const,
};

describe('administrator-reviewed source registry', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPool.mockReturnValue({});
  });

  it('uses the latest reviewed policy and canonicalises source aliases', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [currentPolicy] });
    const result = await assessSourceUseWithRegistry('chirps-rainfall', 'advisory_context', 'regional');
    expect(result.allowed).toBe(true);
    expect(result.attribution).toContain('CHIRPS v3');
    expect(mockQuery.mock.calls[0]?.[1]).toEqual(['chirps3']);
  });

  it('denies farm-scale decisions when the registered product is regional', async () => {
    // Licensed for farm decisions, so only the product's regional scale can refuse it.
    mockQuery.mockResolvedValueOnce({ rows: [{ ...currentPolicy, permitted_uses: [...currentPolicy.permitted_uses, 'local_farm_decision'] }] });
    const result = await assessSourceUseWithRegistry('chirps3', 'local_farm_decision', 'farm');
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('plot scale');
  });

  it('honours revocation even when the built-in policy would otherwise allow use', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ ...currentPolicy, status: 'revoked' }] });
    const result = await assessSourceUseWithRegistry('chirps3', 'advisory_context', 'regional');
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('revoked');
  });

  it('does not silently use a stale policy after expiry', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ ...currentPolicy, expires_at: new Date('2020-01-01') }] });
    const result = await assessSourceUseWithRegistry('chirps3', 'advisory_context', 'regional');
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('expired');
  });

  it('fails closed when the registry cannot be queried', async () => {
    mockQuery.mockRejectedValueOnce(new Error('database connection unavailable'));
    const result = await assessSourceUseWithRegistry('chirps3', 'advisory_context', 'regional');
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('could not be checked');
  });

  it('denies a normally permitted source when the production registry pool is missing', async () => {
    const previous = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      mockPool.mockReturnValue(null);
      const result = await assessSourceUseWithRegistry('chirps3', 'advisory_context', 'regional');
      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('database pool unavailable');
      expect(mockQuery).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  });

  it('continues to fail closed for an unknown source when no registry pool is configured', async () => {
    mockPool.mockReturnValue(null);
    const result = await assessSourceUseWithRegistry('new-unknown-source', 'model_training');
    expect(result.allowed).toBe(false);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
