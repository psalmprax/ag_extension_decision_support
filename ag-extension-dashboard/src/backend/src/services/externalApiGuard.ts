import { createHash } from 'node:crypto';
import { cacheGet, cacheSet, getCache } from '@/services/cacheService';
import { withExternalCacheLease } from './externalCacheLease';
import { acquireExternalQuota } from './externalQuota';
import { logger } from '@/utils/logger';

// ─── Cross-replica Rate Limiter (fixed window per external API domain) ──
//
// The token-bucket parameters (maxTokens, refillRate) are mapped to an
// equivalent fixed window: `maxTokens` requests per `maxTokens / refillRate`
// seconds. Counters live in Redis (sharedState) so N replicas share the same
// upstream quota; local fallback is used only when no Redis client exists.

async function tryAcquireToken(domain: string, maxTokens: number, refillRate: number, signal: AbortSignal): Promise<boolean> {
  const windowMs = Math.max(1000, Math.round((maxTokens / Math.max(refillRate, 0.001)) * 1000));
  return acquireExternalQuota(`ext-api:${domain}`, windowMs, maxTokens, signal);
}

// ─── Rate-Limit Config per External API ────────────────────────────────

interface ExternalApiConfig {
  domain: string;
  maxTokens: number;
  refillRate: number;
  cacheTtlSeconds: number;
  cacheKeyPrefix: string;
}

const API_CONFIGS: Record<string, ExternalApiConfig> = {
  faostat: {
    domain: 'fenixservices.fao.org',
    maxTokens: 30,
    refillRate: 0.5,       // 1 token every 2s → 30 req/min
    cacheTtlSeconds: 6 * 3600,    // 6h (daily/monthly data)
    cacheKeyPrefix: 'ext:faostat:',
  },
  nasaPower: {
    domain: 'power.larc.nasa.gov',
    maxTokens: 20,
    refillRate: 0.33,      // ~20 req/min
    cacheTtlSeconds: 6 * 3600,    // 6h (daily data)
    cacheKeyPrefix: 'ext:nasa:',
  },
  usdaPsd: {
    domain: 'apps.fas.usda.gov',
    maxTokens: 30,
    refillRate: 0.5,       // 30 req/min
    cacheTtlSeconds: 24 * 3600,   // 24h (annual data)
    cacheKeyPrefix: 'ext:usda:',
  },
  openMeteo: {
    domain: 'api.open-meteo.com',
    maxTokens: 100,
    refillRate: 2,         // 120 req/min (API limit is 10k/day)
    cacheTtlSeconds: 15 * 60,     // 15m (forecast changes frequently)
    cacheKeyPrefix: 'ext:meteo:',
  },
  openERate: {
    domain: 'open.er-api.com',
    maxTokens: 30,
    refillRate: 0.5,       // 30 req/min
    cacheTtlSeconds: 3600,         // 1h (FX rates update hourly)
    cacheKeyPrefix: 'ext:fx:',
  },
  giews: {
    domain: 'fenixservices.fao.org',
    maxTokens: 30,
    refillRate: 0.5,       // shared with FAOSTAT
    cacheTtlSeconds: 6 * 3600,
    cacheKeyPrefix: 'ext:giews:',
  },
  weatherApi: {
    domain: 'api.weatherapi.com',
    maxTokens: 50,
    refillRate: 1,         // 60 req/min
    cacheTtlSeconds: 15 * 60,     // 15m
    cacheKeyPrefix: 'ext:weatherapi:',
  },
  soilGrids: {
    domain: 'rest.isric.org',
    maxTokens: 30,
    refillRate: 0.5,       // ~30 req/min — SoilGrids is generous but we cache heavily
    cacheTtlSeconds: 12 * 3600,    // 12h (soil baselines are static)
    cacheKeyPrefix: 'ext:soilgrids:',
  },
  chirps: {
    domain: 'data.chc.ucsb.edu',
    maxTokens: 12,
    refillRate: 0.2,       // 12 requests/minute per application instance/shared Redis window
    cacheTtlSeconds: 30 * 24 * 3600, // final monthly rainfall rasters are versioned
    cacheKeyPrefix: 'ext:chirps:',
  },
  soilMoisture: {
    domain: 'api.open-meteo.com',
    maxTokens: 100,
    refillRate: 2,
    cacheTtlSeconds: 30 * 60,     // 30m (soil moisture changes daily)
    cacheKeyPrefix: 'ext:soilmoisture:',
  },
};

// ─── Public API ────────────────────────────────────────────────────────

const MAX_IN_FLIGHT = 128;
const CALLER_DEADLINE_MS = 60_000;

// A caller deadline does not cancel the underlying transport. Keep its slot until it settles.
async function awaitExternalResult<T>(pending: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([pending, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('External API response deadline exceeded')), CALLER_DEADLINE_MS);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
const inFlight = new Map<string, Promise<unknown>>();
let uncachedInFlight = 0;

function operationDeadline() {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error('External API response deadline exceeded'));
  }, CALLER_DEADLINE_MS);
  return { signal: controller.signal, finish: () => clearTimeout(timer) };
}
const stats = { requests: 0, cachedRequests: 0, uncachedRequests: 0, hits: 0, coalesced: 0,
  successfulCoalesced: 0, upstreamStarts: 0, uncachedUpstreamStarts: 0, failures: 0, rateLimited: 0, capacityRejected: 0 };

export function getExternalApiEfficiencyStats() {
  return { ...stats, inFlight: inFlight.size + uncachedInFlight, maxInFlight: MAX_IN_FLIGHT,
    avoidedFetches: stats.hits + stats.successfulCoalesced };
}

/**
 * Public-data fetches only. Callers must supply a key for the complete
 * response-affecting parameters and enforce source permissions outside this guard.
 * Uncached ingestion deliberately does not join these requests.
 */
export async function rateLimitedFetch<T>(
  apiName: keyof typeof API_CONFIGS,
  cacheKey: string,
  fetchFn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const config = API_CONFIGS[apiName];
  // The cache and its :lease suffix must hash to the same Redis Cluster slot.
  // Rotate v3 rather than mixing untagged and tagged ownership namespaces.
  const digest = createHash('sha256').update(config.cacheKeyPrefix).update(cacheKey).digest('hex');
  const fullCacheKey = config.cacheKeyPrefix + 'v4:{' + digest + '}';
  stats.requests++;
  stats.cachedRequests++;
  const existing = inFlight.get(fullCacheKey);
  if (existing) {
    stats.coalesced++;
    const result = structuredClone(await awaitExternalResult(existing)) as T;
    stats.successfulCoalesced++;
    return result;
  }
  if (inFlight.size + uncachedInFlight >= MAX_IN_FLIGHT) {
    stats.capacityRejected++;
    throw new Error('External API fetch capacity exhausted');
  }
  const deadline = operationDeadline();
  const load = async () => {
    deadline.signal.throwIfAborted();
    if (!(await tryAcquireToken(config.domain, config.maxTokens, config.refillRate, deadline.signal))) {
      stats.rateLimited++;
      throw new Error(`External API rate limit exceeded for ${apiName}`);
    }
    deadline.signal.throwIfAborted();
    stats.upstreamStarts++;
    try {
      const data = await fetchFn(deadline.signal);
      deadline.signal.throwIfAborted();
      return data;
    } catch (error) {
      stats.failures++;
      throw error;
    }
  };
  const local = async () => {
    const cached = await readExternalCache<T>(fullCacheKey);
    deadline.signal.throwIfAborted();
    if (cached !== null) {
      stats.hits++;
      return cached.value;
    }
    let data: T;
    try { data = await load(); }
    catch (error) {
      deadline.signal.throwIfAborted();
      const retry = await readExternalCache<T>(fullCacheKey);
      deadline.signal.throwIfAborted();
      if (retry !== null) { stats.hits++; return retry.value; }
      throw error;
    }
    deadline.signal.throwIfAborted();
    // Keep the slot until the cache write settles: otherwise a late-arriving
    // request could miss Redis and start another upstream call.
    try {
      const serialized = JSON.stringify(data);
      if (!deadline.signal.aborted && serialized !== undefined) await cacheSet(fullCacheKey, serialized, config.cacheTtlSeconds);
    } catch {
      logger.warn('[ext-api] Failed to cache response');
    }
    deadline.signal.throwIfAborted();
    return data;
  };
  const pending = Promise.resolve().then(() => withExternalCacheLease(
    fullCacheKey, config.cacheTtlSeconds, deadline.signal, load, local, () => { stats.hits++; },
  ));
  inFlight.set(fullCacheKey, pending);
  const release = () => { deadline.finish(); if (inFlight.get(fullCacheKey) === pending) inFlight.delete(fullCacheKey); };
  void pending.then(release, release);
  return structuredClone(await awaitExternalResult(pending));
}

async function readExternalCache<T>(key: string): Promise<{ value: T } | null> {
  try {
    const cached = await cacheGet(key);
    return cached === null ? null : { value: JSON.parse(cached) as T };
  } catch {
    return null;
  }
}

/** Fresh bounded retrieval for an explicitly authorized ingestion. No cache or stale fallback. */
export async function rateLimitedUncachedFetch<T>(apiName: keyof typeof API_CONFIGS, fetchFn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const config = API_CONFIGS[apiName];
  stats.requests++;
  stats.uncachedRequests++;
  if (inFlight.size + uncachedInFlight >= MAX_IN_FLIGHT) {
    stats.capacityRejected++;
    throw new Error('External API fetch capacity exhausted');
  }
  uncachedInFlight++;
  const deadline = operationDeadline();
  const pending = Promise.resolve().then(async () => {
    if (!(await tryAcquireToken(config.domain, config.maxTokens, config.refillRate, deadline.signal))) {
      stats.rateLimited++;
      throw new Error('External source request limit exceeded');
    }
    deadline.signal.throwIfAborted();
    stats.upstreamStarts++;
    stats.uncachedUpstreamStarts++;
    try {
      const data = await fetchFn(deadline.signal);
      deadline.signal.throwIfAborted();
      return data;
    } catch (error) {
      stats.failures++;
      throw error;
    }
  });
  const release = () => { deadline.finish(); uncachedInFlight--; };
  void pending.then(release, release);
  return awaitExternalResult(pending);
}

/**
 * Returns a safe subset of API config for diagnostics / health checks.
 */
export function getExternalApiStatus(): Record<string, { maxRequests: number; windowSeconds: number; store: 'redis' | 'process-local' | 'unavailable' }> {
  const redis = getCache();
  const store = redis ? (redis.isReady ? 'redis' : 'unavailable') : 'process-local';
  const status: Record<string, { maxRequests: number; windowSeconds: number; store: 'redis' | 'process-local' | 'unavailable' }> = {};
  for (const [name, cfg] of Object.entries(API_CONFIGS)) {
    status[name] = {
      maxRequests: cfg.maxTokens,
      windowSeconds: Math.round(cfg.maxTokens / Math.max(cfg.refillRate, 0.001)),
      store,
    };
  }
  return status;
}