import { randomUUID } from 'node:crypto';
import { getCache } from '@/services/cacheService';
import { withAdvisoryTimeout } from './advisoryRuntime';
import type { FinalAnswer } from './types';

const ACQUIRE = "return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) and 1 or 0";
const RELEASE = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";
const RENEW = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0";
const LEASE_MS = 45_000;
const RENEW_MS = 15_000;
const MAX_OWNER_MS = 120_000;
const COMMAND_MS = 250;
const FOLLOWER_MS = 4_000;
const POLL_MS = 500;
const MAX_COORDINATED_REQUESTS = 32;
let active = 0;

type Acquire = (budget?: number) => Promise<unknown>;
type LeaseCommand = (script: string, args: string[], budget?: number) => Promise<unknown>;
type CacheCheck = (budget?: number) => Promise<FinalAnswer | null>;
type Deliver = (cached: FinalAnswer) => Promise<FinalAnswer>;
type Generate = (awaitPublication: boolean) => Promise<FinalAnswer>;

async function waitForOwnership(acquire: Acquire): Promise<{ acquired: boolean; remaining: number }> {
    const deadline = Date.now() + FOLLOWER_MS;
    while (Date.now() + POLL_MS + COMMAND_MS < deadline) {
        await new Promise(resolve => setTimeout(resolve, POLL_MS));
        try {
            const result = await acquire(deadline - Date.now());
            if (result === 1) return { acquired: true, remaining: 0 };
            if (result !== 0) break;
        } catch { break; }
    }
    return { acquired: false, remaining: Math.min(1000, deadline - Date.now()) };
}

function startRenewal(command: LeaseCommand, token: string): () => Promise<void> {
    const deadline = Date.now() + MAX_OWNER_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let renewing: Promise<void> | undefined;
    let stopped = false;
    const renew = () => {
        if (stopped) return;
        const ttl = Math.min(LEASE_MS, deadline - Date.now());
        if (ttl <= 0) return;
        renewing = command(RENEW, [token, String(ttl)])
            .then(value => { if (value === 1) schedule(); })
            .catch(() => { /* loss or uncertainty: stop renewing */ });
    };
    const schedule = () => {
        if (stopped || Date.now() + RENEW_MS >= deadline) return;
        timer = setTimeout(renew, RENEW_MS);
        timer.unref?.();
    };
    schedule();
    return async () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        await renewing;
    };
}

async function runAsOwner(command: LeaseCommand, token: string, check: CacheCheck, deliver: Deliver, generate: Generate): Promise<FinalAnswer> {
    const stopRenewal = startRenewal(command, token);
    try {
        const cached = await check();
        return cached ? await deliver(cached) : await generate(true);
    } finally {
        await stopRenewal();
        try { await command(RELEASE, [token]); } catch { /* lease expires */ }
    }
}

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
    if (!redis?.isReady || active >= MAX_COORDINATED_REQUESTS) return generate(false);
    active++;
    const key = 'ag:shared-generation:v1:' + scopeKey;
    const token = randomUUID();
    const command = (script: string, args: string[], budget = COMMAND_MS) => redis.withCommandOptions({
        abortSignal: AbortSignal.timeout(Math.max(1, Math.min(COMMAND_MS, budget))),
    }).eval(script, { keys: [key], arguments: args });
    const check = async (budget = 1000): Promise<FinalAnswer | null> => {
        if (budget <= 0) return null;
        try { return await withAdvisoryTimeout(reuse, Math.min(1000, budget), 'Shared generation recheck'); }
        catch { return null; }
    };
    const acquire = (budget = COMMAND_MS) => command(ACQUIRE, [token, String(LEASE_MS)], budget);
    try {
        let acquired: unknown;
        try { acquired = await acquire(); }
        catch { return await generate(false); }
        if (acquired !== 0 && acquired !== 1) return await generate(false);
        if (acquired === 0) {
            const follower = await waitForOwnership(acquire);
            if (!follower.acquired) {
                const cached = await check(follower.remaining);
                return cached ? await deliver(cached) : await generate(false);
            }
        }
        return await runAsOwner(command, token, check, deliver, generate);
    } finally { active--; }
}
