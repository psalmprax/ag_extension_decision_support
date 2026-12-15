import { rateLimitedFetch, rateLimitedUncachedFetch, getExternalApiEfficiencyStats, getExternalApiStatus } from '@/services/externalApiGuard';
import { cacheGet, cacheSet, getCache } from '@/services/cacheService';
import { incrWindow } from '@/services/sharedState';

jest.mock('@/services/cacheService', () => ({ cacheGet: jest.fn(), cacheSet: jest.fn(), getCache: jest.fn() }));
jest.mock('@/services/sharedState', () => ({ incrWindow: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), debug: jest.fn() } }));

const get = jest.mocked(cacheGet);
const set = jest.mocked(cacheSet);
const quota = jest.mocked(incrWindow);

describe('public external API request efficiency', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    get.mockResolvedValue(null);
    set.mockResolvedValue(true);
    quota.mockResolvedValue({ count: 1 } as Awaited<ReturnType<typeof incrWindow>>);
  });

  it('coalesces overlapping requests before consuming quota and returns independent copies', async () => {
    const before = getExternalApiEfficiencyStats();
    const fetch = jest.fn(async () => ({ values: [1, 2] }));
    const [a, b] = await Promise.all([
      rateLimitedFetch('openMeteo', 'private-location-marker', fetch),
      rateLimitedFetch('openMeteo', 'private-location-marker', fetch),
    ]);
    a.values[0] = 9;
    expect(b.values).toEqual([1, 2]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(quota).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0]![0]).not.toContain('private-location-marker');
    expect(set.mock.calls[0]![0]).toMatch(/:v4:\{[a-f0-9]{64}\}$/);
    const after = getExternalApiEfficiencyStats();
    expect(after.coalesced - before.coalesced).toBe(1);
    expect(after.successfulCoalesced - before.successfulCoalesced).toBe(1);
    expect(after.avoidedFetches - before.avoidedFetches).toBe(1);
    expect(after.upstreamStarts - before.upstreamStarts).toBe(1);
  });

  it('does not coalesce different keys or providers', async () => {
    const fetch = jest.fn(async () => 1);
    await Promise.all([
      rateLimitedFetch('openMeteo', 'a', fetch),
      rateLimitedFetch('openMeteo', 'b', fetch),
      rateLimitedFetch('weatherApi', 'a', fetch),
    ]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('serves cache without acquiring upstream quota', async () => {
    get.mockResolvedValueOnce('{"value":7}');
    const fetch = jest.fn(async () => ({ value: 9 }));
    await expect(rateLimitedFetch('openMeteo', 'cached', fetch)).resolves.toEqual({ value: 7 });
    expect(quota).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shares failures and permits a fresh retry without caching errors', async () => {
    const before = getExternalApiEfficiencyStats();
    const fetch = jest.fn<Promise<number>, []>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(7);
    const results = await Promise.allSettled([
      rateLimitedFetch('openMeteo', 'failure', fetch),
      rateLimitedFetch('openMeteo', 'failure', fetch),
    ]);
    expect(results.map(x => x.status)).toEqual(['rejected', 'rejected']);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
    const after = getExternalApiEfficiencyStats();
    expect(after.coalesced - before.coalesced).toBe(1);
    expect(after.avoidedFetches - before.avoidedFetches).toBe(0);
    await expect(rateLimitedFetch('openMeteo', 'failure', fetch)).resolves.toBe(7);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('bounds caller wait while retaining the real work slot until a stalled fetch settles', async () => {
    jest.useFakeTimers();
    let finish!: (value: number) => void;
    try {
      const fetch = jest.fn(() => new Promise<number>(resolve => { finish = resolve; }));
      const first = rateLimitedFetch('openMeteo', 'deadline-control', fetch);
      const rejected = expect(first).rejects.toThrow('deadline exceeded');
      await jest.advanceTimersByTimeAsync(60_000);
      await rejected;
      expect(getExternalApiEfficiencyStats().inFlight).toBeGreaterThan(0);
      const next = rateLimitedFetch('openMeteo', 'deadline-control', fetch);
      const nextRejected = expect(next).rejects.toThrow('deadline exceeded');
      finish(9);
      await nextRejected;
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(set).not.toHaveBeenCalled();
      expect(getExternalApiEfficiencyStats().inFlight).toBe(0);
      await expect(rateLimitedFetch('openMeteo', 'deadline-control', async () => 10)).resolves.toBe(10);
    } finally { jest.useRealTimers(); }
  });

  it('does not start an upstream call after a stalled quota check exceeds the deadline', async () => {
    jest.useFakeTimers();
    let finish!: (value: Awaited<ReturnType<typeof incrWindow>>) => void;
    try {
      quota.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const fetch = jest.fn(async () => 1);
      const pending = rateLimitedFetch('openMeteo', 'late-quota-control', fetch);
      const rejected = expect(pending).rejects.toThrow('deadline exceeded');
      await jest.advanceTimersByTimeAsync(60_000);
      await rejected;
      finish({ count: 1 } as Awaited<ReturnType<typeof incrWindow>>);
      await jest.advanceTimersByTimeAsync(0);
      expect(fetch).not.toHaveBeenCalled();
      expect(getExternalApiEfficiencyStats().inFlight).toBe(0);
    } finally { jest.useRealTimers(); }
  });

  it('bounds uncached ingestion and signals cancellation without dropping the actual work slot', async () => {
    jest.useFakeTimers();
    let finish!: (value: number) => void;
    let signal: AbortSignal | undefined;
    try {
      const fetch = jest.fn((s: AbortSignal) => {
        signal = s;
        return new Promise<number>(resolve => { finish = resolve; });
      });
      const pending = rateLimitedUncachedFetch('nasaPower', fetch);
      const rejected = expect(pending).rejects.toThrow('deadline exceeded');
      await jest.advanceTimersByTimeAsync(60_000);
      await rejected;
      expect(signal?.aborted).toBe(true);
      expect(getExternalApiEfficiencyStats().inFlight).toBe(1);
      finish(7);
      await jest.advanceTimersByTimeAsync(0);
      expect(getExternalApiEfficiencyStats().inFlight).toBe(0);
      expect(set).not.toHaveBeenCalled();
    } finally { jest.useRealTimers(); }
  });

  it('never joins or caches explicitly uncached ingestion', async () => {
    const before = getExternalApiEfficiencyStats();
    const fetch = jest.fn(async () => 1);
    await Promise.all([rateLimitedUncachedFetch('nasaPower', fetch), rateLimitedUncachedFetch('nasaPower', fetch)]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(quota).toHaveBeenCalledTimes(2);
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    const after = getExternalApiEfficiencyStats();
    expect(after.requests - before.requests).toBe(2);
    expect(after.uncachedRequests - before.uncachedRequests).toBe(2);
    expect(after.upstreamStarts - before.upstreamStarts).toBe(2);
    expect(after.uncachedUpstreamStarts - before.uncachedUpstreamStarts).toBe(2);
    expect(after.avoidedFetches - before.avoidedFetches).toBe(0);
  });

  it('counts uncached quota denial and upstream failure separately', async () => {
    const before = getExternalApiEfficiencyStats();
    quota.mockResolvedValueOnce({ count: 1000 } as Awaited<ReturnType<typeof incrWindow>>);
    const denied = jest.fn(async () => 1);
    await expect(rateLimitedUncachedFetch('nasaPower', denied)).rejects.toThrow('request limit exceeded');
    expect(denied).not.toHaveBeenCalled();
    await expect(rateLimitedUncachedFetch('nasaPower', async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    const after = getExternalApiEfficiencyStats();
    expect(after.uncachedRequests - before.uncachedRequests).toBe(2);
    expect(after.uncachedUpstreamStarts - before.uncachedUpstreamStarts).toBe(1);
    expect(after.rateLimited - before.rateLimited).toBe(1);
    expect(after.failures - before.failures).toBe(1);
  });

  it('reports configured but unready Redis as unavailable, not local fallback', () => {
    const cache = jest.mocked(getCache);
    cache.mockReturnValue({ isOpen: true, isReady: false } as unknown as ReturnType<typeof getCache>);
    expect(getExternalApiStatus().nasaPower?.store).toBe('unavailable');
    cache.mockReturnValue({ isOpen: true, isReady: true } as unknown as ReturnType<typeof getCache>);
    expect(getExternalApiStatus().nasaPower?.store).toBe('redis');
    cache.mockReturnValue(null);
    expect(getExternalApiStatus().nasaPower?.store).toBe('process-local');
  });
});
