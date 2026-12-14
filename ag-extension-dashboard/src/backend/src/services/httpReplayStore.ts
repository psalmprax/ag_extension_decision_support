import { getCache } from '@/services/cacheService';

export type ReplayReservation = { kind: 'acquired' } | { kind: 'inflight' } | { kind: 'cached'; value: string };

// One Redis command for cache lookup and lease acquisition. Preserve the existing
// key names for compatibility with records from the previous release.
const RESERVE = `
local cached = redis.call('GET', KEYS[1])
if cached then return 'C' .. cached end
local acquired = redis.call('SET', KEYS[2], ARGV[1], 'PX', ARGV[2], 'NX')
if acquired then return 'A' end
return 'I'
`;

// A late handler must never publish over, or release, a newer owner's lease.
const COMPLETE = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
if ARGV[2] ~= '' then redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3]) end
redis.call('DEL', KEYS[2])
return 1
`;

// Renewal can extend only the current owner's unexpired lease.
const RENEW = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('PEXPIRE', KEYS[1], ARGV[2])
`;

const local = new Map<string, { value: string; expiresAt: number }>();
function readLocal(key: string): string | null {
    const item = local.get(key);
    if (!item) return null;
    if (item.expiresAt <= Date.now()) {
        local.delete(key);
        return null;
    }
    return item.value;
}
function writeLocal(key: string, value: string, ttl: number): void {
    local.set(key, { value, expiresAt: Date.now() + ttl });
    if (local.size > 50_000) {
        for (const [k, item] of local) if (item.expiresAt <= Date.now()) local.delete(k);
    }
}

export async function reserveHttpReplay(cacheKey: string, inflightKey: string, owner: string, ttl: number): Promise<ReplayReservation> {
    const client = getCache();
    if (client?.isOpen) {
        const result = await client.eval(RESERVE, { keys: [cacheKey, inflightKey], arguments: [owner, String(ttl)] });
        if (result === 'A') return { kind: 'acquired' };
        if (result === 'I') return { kind: 'inflight' };
        if (typeof result === 'string' && result.startsWith('C')) return { kind: 'cached', value: result.slice(1) };
        throw new Error('Unexpected HTTP replay reservation result');
    }
    if (process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test') {
        throw new Error('Shared HTTP replay state unavailable');
    }
    const cached = readLocal(cacheKey);
    if (cached !== null) return { kind: 'cached', value: cached };
    if (readLocal(inflightKey) !== null) return { kind: 'inflight' };
    writeLocal(inflightKey, owner, ttl);
    return { kind: 'acquired' };
}

export async function completeHttpReplay(cacheKey: string, inflightKey: string, owner: string, value: string | null, ttl: number): Promise<boolean> {
    const client = getCache();
    if (client?.isOpen) {
        const result = await client.eval(COMPLETE, { keys: [cacheKey, inflightKey], arguments: [owner, value ?? '', String(ttl)] });
        if (result !== 0 && result !== 1) throw new Error('Unexpected HTTP replay completion result');
        return result === 1;
    }
    if (process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test') {
        throw new Error('Shared HTTP replay state unavailable');
    }
    if (readLocal(inflightKey) !== owner) return false;
    if (value !== null) writeLocal(cacheKey, value, ttl);
    local.delete(inflightKey);
    return true;
}

export async function renewHttpReplay(inflightKey: string, owner: string, ttl: number): Promise<boolean> {
    const client = getCache();
    if (client?.isOpen) {
        const result = await client.eval(RENEW, { keys: [inflightKey], arguments: [owner, String(ttl)] });
        if (result !== 0 && result !== 1) throw new Error('Unexpected HTTP replay renewal result');
        return result === 1;
    }
    if (process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test') {
        throw new Error('Shared HTTP replay state unavailable');
    }
    if (readLocal(inflightKey) !== owner) return false;
    writeLocal(inflightKey, owner, ttl);
    return true;
}

export function resetHttpReplayForTests(): void { local.clear(); }
