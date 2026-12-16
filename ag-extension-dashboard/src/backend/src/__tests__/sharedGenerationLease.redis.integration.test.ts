import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { coordinateSharedGeneration } from '@/services/knowledge/sharedGenerationLease';
import { getCache } from '@/services/cacheService';
import type { FinalAnswer } from '@/services/knowledge/types';

jest.mock('@/services/cacheService', () => ({ getCache: jest.fn() }));
const url = process.env.EXTERNAL_CACHE_TEST_REDIS_URL;
const mockCache = jest.mocked(getCache);
const scope = randomUUID();
const key = 'ag:shared-generation:v1:' + scope;
const fresh: FinalAnswer = { answer: 'synthetic', reasoning: '', contextUsed: [], cached: false };
const cached = { ...fresh, cached: true };

(url ? describe : describe.skip)('shared generation coordination on real Redis', () => {
    let a: ReturnType<typeof createClient>;
    let b: ReturnType<typeof createClient>;
    beforeAll(async () => {
        a = createClient({ url, socket: { connectTimeout: 2000, reconnectStrategy: false } });
        b = a.duplicate();
        a.on('error', () => {}); b.on('error', () => {});
        await Promise.all([a.connect(), b.connect()]);
    }, 10000);
    afterAll(async () => {
        try { if (a?.isReady) await a.del(key); }
        finally { if (a?.isOpen) a.destroy(); if (b?.isOpen) b.destroy(); }
    });
    it('reuses published output across two independent Redis connections without sharing raw generation', async () => {
        let publish!: () => void;
        let enter!: () => void;
        const hold = new Promise<void>(resolve => { publish = resolve; });
        const entered = new Promise<void>(resolve => { enter = resolve; });
        let available: FinalAnswer | null = null;
        const reuse = async () => available;
        const deliver = async (answer: FinalAnswer) => answer;
        mockCache.mockReturnValue(a as unknown as ReturnType<typeof getCache>);
        const first = coordinateSharedGeneration(scope, reuse, deliver, async () => {
            enter(); await hold; available = cached; return fresh;
        });
        await entered;
        const followerGenerate = jest.fn(async () => fresh);
        mockCache.mockReturnValue(b as unknown as ReturnType<typeof getCache>);
        try {
            expect(await b.get(key)).toMatch(/^[a-f0-9-]{36}$/);
            const second = coordinateSharedGeneration(scope, reuse, deliver, followerGenerate);
            await new Promise(resolve => setTimeout(resolve, 600));
            expect(followerGenerate).not.toHaveBeenCalled();
            publish();
            await expect(Promise.all([first, second])).resolves.toEqual([fresh, cached]);
            expect(followerGenerate).not.toHaveBeenCalled();
            expect(await b.get(key)).toBeNull();
        } finally { publish(); await first; }
    }, 10000);
});
