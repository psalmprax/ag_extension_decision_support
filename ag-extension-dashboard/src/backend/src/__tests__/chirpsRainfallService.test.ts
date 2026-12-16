import { rateLimitedFetch, rateLimitedUncachedFetch } from '@/services/externalApiGuard';
import { assessSourceUseWithRegistry } from '@/services/dataSourceRegistryService';
import { assessSourceUse } from '@/services/agroDecisionIntelligence';

jest.mock('@/services/externalApiGuard', () => ({
  rateLimitedFetch: jest.fn(), rateLimitedUncachedFetch: jest.fn(),
}));
jest.mock('@/services/dataSourceRegistryService', () => ({
  assessSourceUseWithRegistry: jest.fn(),
}));

import {
  chirpsMonthlyUrl,
  ChirpsRainfallService,
  parseGdalXyzOutput,
} from '@/services/data/chirpsRainfallService';

describe('CHIRPS v3 Africa monthly point extraction', () => {
  const assess = jest.mocked(assessSourceUseWithRegistry);
  const cached = jest.mocked(rateLimitedFetch);
  const uncached = jest.mocked(rateLimitedUncachedFetch);
  const allowed = assessSourceUse('chirps3', 'advisory_context', 'regional');

  beforeEach(() => {
    jest.resetAllMocks();
    assess.mockResolvedValue(allowed);
    cached.mockResolvedValue(123);
    uncached.mockResolvedValue(123);
  });

  it('refuses to disclose a cached rainfall observation after rights are revoked', async () => {
    assess.mockResolvedValueOnce(allowed).mockResolvedValueOnce({ ...allowed, allowed: false, reason: 'Revoked' });
    const result = await ChirpsRainfallService.getMonthly(6.5, 3.4, '2020-01');
    expect(cached).toHaveBeenCalledTimes(1);
    expect(result.dataStatus).toBe('unavailable');
    expect(result.rainfallMm).toBeNull();
  });

  it('bypasses shared storage when the current policy permits advice but not storage', async () => {
    const policy = allowed.policy!;
    assess.mockResolvedValue({ ...allowed, policy: { ...policy,
      allowed: { ...policy.allowed, persistent_storage: false } } });
    const result = await ChirpsRainfallService.getMonthly(6.5, 3.4, '2020-01');
    expect(cached).not.toHaveBeenCalled();
    expect(uncached).toHaveBeenCalledTimes(1);
    expect(result.rainfallMm).toBe(123);
  });

  it('partitions cache identity by the reviewed source policy and rejects changed policy during retrieval', async () => {
    const policy = allowed.policy!;
    const changed = { ...allowed, policy: { ...policy, version: 'different-review' } };
    assess.mockResolvedValueOnce(allowed).mockResolvedValueOnce(changed);
    const old = await ChirpsRainfallService.getMonthly(6.5, 3.4, '2020-01');
    expect(old.rainfallMm).toBeNull();
    assess.mockResolvedValue(changed);
    const current = await ChirpsRainfallService.getMonthly(6.5, 3.4, '2020-01');
    expect(current.rainfallMm).toBe(123);
    expect(cached.mock.calls[0]?.[1]).not.toBe(cached.mock.calls[1]?.[1]);
  });

  it('builds the official publisher-hosted monthly GeoTIFF URL', () => {
    expect(chirpsMonthlyUrl('2026-10')).toBe(
      'https://data.chc.ucsb.edu/products/CHIRPS/v3.0/monthly/africa/tifs/chirps-v3.0.2026.10.tif',
    );
  });

  it('rejects invalid month names rather than interpolating arbitrary URLs', () => {
    expect(() => chirpsMonthlyUrl('2026-13')).toThrow('month must be YYYY-MM');
    expect(() => chirpsMonthlyUrl('../private')).toThrow('month must be YYYY-MM');
  });

  it('parses one XYZ pixel and retains rainfall precision', () => {
    expect(parseGdalXyzOutput('36.75 -1.25 123.456\n')).toBe(123.46);
  });

  it.each(['', '36.75 -1.25 -9999', '36.75 -1.25 NaN', '36.75 -1.25 2501'])(
    'rejects missing or invalid pixel output: %s',
    output => expect(() => parseGdalXyzOutput(output)).toThrow(),
  );

  it('rejects points outside the Africa product coverage', async () => {
    await expect(ChirpsRainfallService.getMonthly(51.5, -0.1, '2026-10'))
      .rejects.toThrow('coordinates within');
  });

  it('rejects a future month rather than requesting unpublished data', async () => {
    await expect(ChirpsRainfallService.getMonthly(6.5, 3.4, '2099-01'))
      .rejects.toThrow('Future months');
  });
});
