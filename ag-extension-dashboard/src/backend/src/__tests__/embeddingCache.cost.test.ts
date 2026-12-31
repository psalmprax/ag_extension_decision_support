import { runWithRequestContext } from '@/services/requestContext';
import { AIRouter } from '@/services/aiProvider/aiProvider';
import { getEmbedding, getEmbeddingCacheStats } from '@/services/embeddingCache';

jest.mock('@/services/aiProvider/aiProvider', () => ({ AIRouter: { routeRequest: jest.fn() } }));
jest.mock('@/config', () => ({ config: { ai: { embeddings: { provider: 'test-provider', model: 'test-model' } } } }));
jest.mock('@/services/embeddingDimensions', () => ({ EMBEDDING_DIMENSIONS: 3 }));

const route = jest.mocked(AIRouter.routeRequest);
const vector = [1, 2, 3];
const result = { embedding: vector } as Awaited<ReturnType<typeof AIRouter.routeRequest>>;
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

describe('embedding cache cost and concurrency controls', () => {
    beforeEach(() => { route.mockReset(); });
    afterEach(() => { jest.useRealTimers(); });

    it('coalesces concurrent exact requests and returns independent vectors', async () => {
        const before = getEmbeddingCacheStats();
        route.mockResolvedValue(result);
        const [a, b, c] = await Promise.all([getEmbedding('concurrent'), getEmbedding('concurrent'), getEmbedding('concurrent')]);
        expect(route).toHaveBeenCalledTimes(1);
        a[0] = 999;
        expect(b).toEqual(vector);
        expect(c).toEqual(vector);
        expect(await getEmbedding('concurrent')).toEqual(vector);
        const after = getEmbeddingCacheStats();
        expect(after.requests - before.requests).toBe(4);
        expect(after.providerStarts - before.providerStarts).toBe(1);
        expect(after.coalesced - before.coalesced).toBe(2);
        expect(after.successfulCoalesced - before.successfulCoalesced).toBe(2);
        expect(after.hits - before.hits).toBe(1);
        expect(after.avoidedRouterCalls - before.avoidedRouterCalls).toBe(3);
        expect(after.inFlight).toBe(before.inFlight);
    });

    it('never shares private query vectors or pending requests across actors', async () => {
        route.mockResolvedValue(result);
        const ask = (userId: string) => runWithRequestContext({ userId, correlationId: userId }, () => getEmbedding('private crop observation'));
        await Promise.all([ask('alice'), ask('bob'), ask('alice')]);
        expect(route).toHaveBeenCalledTimes(2);
    });

    it('partitions authenticated and anonymous cache namespaces even with equal identifiers', async () => {
        route.mockResolvedValue(result);
        const actor = () => runWithRequestContext({ userId: 'identifier', correlationId: 'different' }, () => getEmbedding('scope collision'));
        const anonymous = () => runWithRequestContext({ correlationId: 'identifier' }, () => getEmbedding('scope collision'));
        await Promise.all([actor(), anonymous(), actor(), anonymous()]);
        expect(route).toHaveBeenCalledTimes(2);
    });

    it('keeps a slow provider call private across retries and actors', async () => {
        jest.useFakeTimers();
        let finish!: (value: typeof result) => void;
        route.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(result);
        const ask = (userId: string) => runWithRequestContext({ userId, correlationId: userId }, () => getEmbedding('scoped slow'));
        const first = expect(ask('actor-one')).rejects.toThrow('timed out');
        await jest.advanceTimersByTimeAsync(3500);
        await first;
        const retry = ask('actor-one');
        await expect(ask('actor-two')).resolves.toEqual(vector);
        expect(route).toHaveBeenCalledTimes(2);
        finish(result);
        await expect(retry).resolves.toEqual(vector);
        await settle();
        await expect(ask('actor-one')).resolves.toEqual(vector);
        expect(route).toHaveBeenCalledTimes(2);
    });

    it('keeps case and whitespace distinct', async () => {
        route.mockResolvedValue(result);
        await Promise.all([getEmbedding('Case'), getEmbedding('case'), getEmbedding('case ')]);
        expect(route).toHaveBeenCalledTimes(3);
    });

    it('shares a failure without caching it and permits a retry after settlement', async () => {
        const before = getEmbeddingCacheStats();
        route.mockRejectedValueOnce(new Error('provider failed')).mockResolvedValueOnce(result);
        const attempts = await Promise.allSettled([getEmbedding('failure'), getEmbedding('failure')]);
        expect(attempts.map(x => x.status)).toEqual(['rejected', 'rejected']);
        expect(route).toHaveBeenCalledTimes(1);
        const after = getEmbeddingCacheStats();
        expect(after.coalesced - before.coalesced).toBe(1);
        expect(after.avoidedRouterCalls - before.avoidedRouterCalls).toBe(0);
        await settle();
        await expect(getEmbedding('failure')).resolves.toEqual(vector);
        expect(route).toHaveBeenCalledTimes(2);
    });

    it('rejects invalid dimensions without caching', async () => {
        route.mockResolvedValueOnce({ embedding: [1] } as typeof result).mockResolvedValueOnce(result);
        await expect(getEmbedding('invalid-dimensions')).rejects.toThrow('dimensions');
        await settle();
        await expect(getEmbedding('invalid-dimensions')).resolves.toEqual(vector);
        expect(route).toHaveBeenCalledTimes(2);
    });

    it.each([
        { name: 'nan', components: [NaN, 2, 3] },
        { name: 'infinity', components: [1, Infinity, 3] },
        { name: 'negative-infinity', components: [1, -Infinity, 3] },
        { name: 'sparse', components: new Array<number>(3) },
    ])('rejects $name vectors without caching', async ({ name, components }) => {
        route.mockResolvedValueOnce({ embedding: components } as typeof result).mockResolvedValueOnce(result);
        const key = 'invalid-components:' + name;
        await expect(getEmbedding(key)).rejects.toThrow('non-finite');
        await settle();
        await expect(getEmbedding(key)).resolves.toEqual(vector);
        expect(route).toHaveBeenCalledTimes(2);
    });

    // Live checks' retrieval evaluation: the first seed article's provider call outran the
    // 3.5 s budget and both retries failed at once, joined to the call that had timed out.
    it('lets a retry after a timeout wait for the provider call still running, and caches its result', async () => {
        jest.useFakeTimers();
        let finish!: (value: typeof result) => void;
        route.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(result);
        const slotsBefore = getEmbeddingCacheStats().inFlight;
        const first = getEmbedding('timeout');
        const rejected = expect(first).rejects.toThrow('timed out');
        await jest.advanceTimersByTimeAsync(3500);
        await rejected;
        // The call that timed out still holds its slot until the provider answers.
        expect(getEmbeddingCacheStats().inFlight).toBe(slotsBefore + 1);
        const retry = getEmbedding('timeout');
        await jest.advanceTimersByTimeAsync(1500);
        finish(result);
        await expect(retry).resolves.toEqual(vector);
        expect(route).toHaveBeenCalledTimes(1);
        await settle();
        expect(getEmbeddingCacheStats().inFlight).toBe(slotsBefore);
        await expect(getEmbedding('timeout')).resolves.toEqual(vector);
        expect(route).toHaveBeenCalledTimes(1);
    });

    it('gives each caller its own deadline while one provider call stays slow', async () => {
        jest.useFakeTimers();
        let finish!: (value: typeof result) => void;
        route.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(result);
        const first = expect(getEmbedding('slow')).rejects.toThrow('timed out');
        await jest.advanceTimersByTimeAsync(3000);
        let secondSettled = false;
        const second = getEmbedding('slow');
        void second.then(() => { secondSettled = true; }, () => { secondSettled = true; });
        const secondRejected = expect(second).rejects.toThrow('timed out');
        await jest.advanceTimersByTimeAsync(500);
        await first;
        expect(secondSettled).toBe(false);
        await jest.advanceTimersByTimeAsync(3000);
        await secondRejected;
        expect(route).toHaveBeenCalledTimes(1);
        finish(result);
        await settle();
        await expect(getEmbedding('slow')).resolves.toEqual(vector);
        expect(route).toHaveBeenCalledTimes(1);
    });

    it('starts a new provider call once a timed-out call has failed', async () => {
        jest.useFakeTimers();
        let fail!: (error: Error) => void;
        route.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; })).mockResolvedValueOnce(result);
        const first = expect(getEmbedding('slow-then-failed')).rejects.toThrow('timed out');
        await jest.advanceTimersByTimeAsync(3500);
        await first;
        fail(new Error('provider failed late'));
        await settle();
        await expect(getEmbedding('slow-then-failed')).resolves.toEqual(vector);
        expect(route).toHaveBeenCalledTimes(2);
    });
});
