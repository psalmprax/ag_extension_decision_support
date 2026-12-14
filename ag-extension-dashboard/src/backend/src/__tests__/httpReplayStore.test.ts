import { reserveHttpReplay, completeHttpReplay, renewHttpReplay, resetHttpReplayForTests } from '@/services/httpReplayStore';
import { getCache } from '@/services/cacheService';
import { createClient } from 'redis';

jest.mock('@/services/cacheService', () => ({ getCache: jest.fn() }));
const cache = jest.mocked(getCache);

describe('HTTP replay reservations', () => {
    const previousEnv = process.env.NODE_ENV;
    beforeEach(() => {
        process.env.NODE_ENV = 'test';
        resetHttpReplayForTests();
        cache.mockReturnValue(null);
    });
    afterEach(() => {
        jest.restoreAllMocks();
        if (previousEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousEnv;
    });

    it('allows one concurrent reservation and atomically publishes the replay', async () => {
        const results = await Promise.all([
            reserveHttpReplay('cache', 'lock', 'a', 1000),
            reserveHttpReplay('cache', 'lock', 'b', 1000),
        ]);
        expect(results).toEqual([{ kind: 'acquired' }, { kind: 'inflight' }]);
        await expect(completeHttpReplay('cache', 'lock', 'a', 'response', 1000)).resolves.toBe(true);
        await expect(reserveHttpReplay('cache', 'lock', 'b', 1000)).resolves.toEqual({ kind: 'cached', value: 'response' });
    });

    it('does not let an expired owner overwrite or release a newer reservation', async () => {
        const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
        await reserveHttpReplay('cache', 'lock', 'a', 100);
        now.mockReturnValue(1200);
        await expect(reserveHttpReplay('cache', 'lock', 'b', 1000)).resolves.toEqual({ kind: 'acquired' });
        await expect(completeHttpReplay('cache', 'lock', 'a', 'stale', 1000)).resolves.toBe(false);
        await expect(reserveHttpReplay('cache', 'lock', 'c', 1000)).resolves.toEqual({ kind: 'inflight' });
        await expect(completeHttpReplay('cache', 'lock', 'b', 'fresh', 1000)).resolves.toBe(true);
        await expect(reserveHttpReplay('cache', 'lock', 'c', 1000)).resolves.toEqual({ kind: 'cached', value: 'fresh' });
    });

    it('renews only the live owner and prevents a retry during an extended lease', async () => {
        const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
        await reserveHttpReplay('cache', 'lock', 'a', 100);
        now.mockReturnValue(1080);
        await expect(renewHttpReplay('lock', 'b', 100)).resolves.toBe(false);
        await expect(renewHttpReplay('lock', 'a', 100)).resolves.toBe(true);
        now.mockReturnValue(1120);
        await expect(reserveHttpReplay('cache', 'lock', 'b', 100)).resolves.toEqual({ kind: 'inflight' });
        now.mockReturnValue(1200);
        await expect(reserveHttpReplay('cache', 'lock', 'b', 100)).resolves.toEqual({ kind: 'acquired' });
        await expect(renewHttpReplay('lock', 'a', 100)).resolves.toBe(false);
        await expect(completeHttpReplay('cache', 'lock', 'b', 'response', 100)).resolves.toBe(true);
    });

    it('fails closed without Redis in production', async () => {
        process.env.NODE_ENV = 'production';
        await expect(reserveHttpReplay('cache', 'lock', 'a', 1000)).rejects.toThrow('Shared HTTP replay state unavailable');
    });

    it('does not fall back to memory when a configured Redis operation fails', async () => {
        const client: NonNullable<ReturnType<typeof getCache>> = createClient({ RESP: 2 });
        jest.spyOn(client, 'isOpen', 'get').mockReturnValue(true);
        const evaluate = jest.spyOn(client, 'eval').mockRejectedValue(new Error('redis unavailable'));
        cache.mockReturnValue(client);
        await expect(reserveHttpReplay('cache', 'lock', 'a', 1000)).rejects.toThrow('redis unavailable');
        expect(evaluate).toHaveBeenCalledTimes(1);
    });
});
