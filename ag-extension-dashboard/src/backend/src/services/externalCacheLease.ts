import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { getCache } from './cacheService';

const ACQUIRE = `
local value = redis.call('GET', KEYS[1])
if value then return {'hit', value} end
if redis.call('SET', KEYS[2], ARGV[1], 'NX', 'PX', ARGV[2]) then return {'owner'} end
return {'busy'}
`;
const PUBLISH = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
redis.call('DEL', KEYS[2])
return 1
`;
const RELEASE = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])
`;
const LEASE_MS = 90_000;
const COMMAND_MS = 2_000;

/** Redis is authoritative for shared cache admission. Do not silently fall back
 * after an uncertain lease command, or another replica may already own the work.
 * The command signal prevents expired queued commands, not server-side execution
 * of a command already sent. Lease expiry and owner checks fence late publication.
 */
export async function withExternalCacheLease<T>(
  cacheKey: string, ttlSeconds: number, signal: AbortSignal,
  load: () => Promise<T>, local: () => Promise<T>, onHit: () => void,
): Promise<T> {
  const redis = getCache();
  if (!redis) return local();
  if (!redis.isReady) throw new Error('External cache coordination unavailable');
  const leaseKey = cacheKey + ':lease';
  const owner = randomUUID();
  const command = (script: string, keys: string[], args: string[], operationSignal?: AbortSignal) =>
    redis.withCommandOptions({
      abortSignal: operationSignal
        ? AbortSignal.any([operationSignal, AbortSignal.timeout(COMMAND_MS)])
        : AbortSignal.timeout(COMMAND_MS),
    }).eval(script, { keys, arguments: args });
  for (;;) {
    signal.throwIfAborted();
    const result = await command(ACQUIRE, [cacheKey, leaseKey], [owner, String(LEASE_MS)], signal);
    if (!Array.isArray(result)) throw new Error('Invalid external cache coordination reply');
    if (result[0] === 'hit' && typeof result[1] === 'string') {
      signal.throwIfAborted();
      const value = JSON.parse(result[1]) as T;
      onHit();
      return value;
    }
    if (result[0] === 'owner') break;
    if (result[0] !== 'busy') throw new Error('Invalid external cache coordination reply');
    await sleep(250, undefined, { signal });
  }
  try {
    signal.throwIfAborted();
    const data = await load();
    signal.throwIfAborted();
    const serialized = JSON.stringify(data);
    if (serialized === undefined) throw new Error('External cache response is not serializable');
    const written = await command(PUBLISH, [cacheKey, leaseKey], [owner, serialized, String(ttlSeconds)], signal);
    if (written !== 1) throw new Error('External cache lease expired before publication');
    signal.throwIfAborted();
    return data;
  } finally {
    // Cleanup remains best effort even after the caller deadline; never delete
    // another owner's reservation. The TTL handles lost cleanup acknowledgements.
    try { await command(RELEASE, [leaseKey], [owner]); } catch { /* expires automatically */ }
  }
}
