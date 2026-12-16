import { getCache } from './cacheService';
import { incrWindow } from './sharedState';

// Single-key script also repairs orphaned counters left by the former
// non-atomic INCR/PEXPIRE implementation without resetting their count.
const INCREMENT = `
local count = redis.call('INCR', KEYS[1])
if redis.call('PTTL', KEYS[1]) < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return count
`;

export async function acquireExternalQuota(key: string, windowMs: number, max: number, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  const redis = getCache();
  if (!redis) {
    const { count } = await incrWindow(key, windowMs);
    signal.throwIfAborted();
    return count <= max;
  }
  if (!redis.isReady) throw new Error('External API quota unavailable');
  const count = await redis.withCommandOptions({
    abortSignal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
  }).eval(INCREMENT, { keys: [key], arguments: [String(windowMs)] });
  signal.throwIfAborted();
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) {
    throw new Error('Invalid external API quota reply');
  }
  return count <= max;
}
