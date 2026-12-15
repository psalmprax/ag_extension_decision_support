import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { getCache } from '@/services/cacheService';
import { withAdvisoryTimeout } from './advisoryRuntime';
import type { FinalAnswer } from './types';

const ACQUIRE = "return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) and 1 or 0";
const RELEASE = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";
const LEASE_MS = 90_000;
const COMMAND_MS = 250;

// Best-effort cost coordination, not an exactly-once execution guarantee.
// Redis contains only opaque scope keys and ownership tokens. PostgreSQL and
// the normal advisory policy remain the only path for sharing an answer.
export async function coordinateSharedGeneration(
    scopeKey: string,
    reuse: () => Promise<FinalAnswer | null>,
    deliver: (cached: FinalAnswer) => Promise<FinalAnswer>,
    generate: (awaitPublication: boolean) => Promise<FinalAnswer>,
): Promise<FinalAnswer> {
    const redis = getCache();
    if (!redis?.isReady) return generate(false);
    const key = 'ag:shared-generation:v1:' + scopeKey;
    const token = randomUUID();
    const command = (script: string, args: string[]) => redis.withCommandOptions({
        abortSignal: AbortSignal.timeout(COMMAND_MS),
    }).eval(script, { keys: [key], arguments: args });
    let acquired: unknown;
    try { acquired = await command(ACQUIRE, [token, String(LEASE_MS)]); }
    catch { return generate(false); }
    if (acquired !== 0 && acquired !== 1) return generate(false);
    const check = async (): Promise<FinalAnswer | null> => {
        try { return await withAdvisoryTimeout(reuse, 1000, 'Shared generation recheck'); }
        catch { return null; }
    };
    if (acquired === 0) {
        // A short wait can recover a recently published answer without waiting
        // the full provider latency. A miss still follows the normal path.
        await sleep(750);
        const cached = await check();
        return cached ? deliver(cached) : generate(false);
    }
    try {
        const cached = await check();
        return cached ? await deliver(cached) : await generate(true);
    } finally {
        try { await command(RELEASE, [token]); } catch { /* lease expires */ }
    }
}
