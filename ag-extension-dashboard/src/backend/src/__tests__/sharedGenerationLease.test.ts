import { coordinateSharedGeneration } from '@/services/knowledge/sharedGenerationLease';
import { getCache } from '@/services/cacheService';
import type { FinalAnswer } from '@/services/knowledge/types';

jest.mock('@/services/cacheService', () => ({ getCache: jest.fn() }));
const evaluate = jest.fn();
const redis = { isReady: true, withCommandOptions: jest.fn(() => ({ eval: evaluate })) };
const cached: FinalAnswer = { answer: 'cached', reasoning: '', contextUsed: [], cached: true };
const fresh: FinalAnswer = { ...cached, cached: false };

describe('best-effort scoped generation lease', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        redis.withCommandOptions.mockReturnValue({ eval: evaluate });
        jest.mocked(getCache).mockReturnValue(redis as unknown as ReturnType<typeof getCache>);
    });
    function execute() {
        const reuse = jest.fn<Promise<FinalAnswer | null>, []>().mockResolvedValue(null);
        const deliver = jest.fn(async (_answer: FinalAnswer) => cached);
        const generate = jest.fn(async (_wait: boolean) => fresh);
        return { reuse, deliver, generate, run: () => coordinateSharedGeneration('scope', reuse, deliver, generate) };
    }
    it('holds an opaque token through publication and releases only that token', async () => {
        evaluate.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
        const x = execute();
        await expect(x.run()).resolves.toEqual(fresh);
        expect(x.generate).toHaveBeenCalledWith(true);
        expect(evaluate.mock.calls[0][1].keys).toEqual(['ag:shared-generation:v1:scope']);
        expect(evaluate.mock.calls[1][1].arguments).toEqual([evaluate.mock.calls[0][1].arguments[0]]);
        expect(evaluate.mock.calls[1][0]).toContain("redis.call('GET'");
    });
    it('rechecks after acquiring ownership and never regenerates a published hit', async () => {
        evaluate.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
        const x = execute(); x.reuse.mockResolvedValueOnce(cached);
        await expect(x.run()).resolves.toEqual(cached);
        expect(x.deliver).toHaveBeenCalledWith(cached);
        expect(x.generate).not.toHaveBeenCalled();
    });
    it('uses a published follower hit without writing or releasing another lease', async () => {
        evaluate.mockResolvedValueOnce(0);
        const x = execute(); x.reuse.mockResolvedValueOnce(cached);
        await expect(x.run()).resolves.toEqual(cached);
        expect(x.generate).not.toHaveBeenCalled();
        expect(evaluate).toHaveBeenCalledTimes(1);
    });
    it('falls back after a busy miss and preserves availability during Redis failure', async () => {
        evaluate.mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('redis down'));
        const x = execute();
        await expect(x.run()).resolves.toEqual(fresh);
        await expect(x.run()).resolves.toEqual(fresh);
        expect(x.generate.mock.calls).toEqual([[false], [false]]);
    });
    it('releases ownership even when generation rejects without repeating generation', async () => {
        evaluate.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
        const x = execute(); x.generate.mockRejectedValueOnce(new Error('generation failed'));
        await expect(x.run()).rejects.toThrow('generation failed');
        expect(evaluate).toHaveBeenCalledTimes(2);
        expect(x.generate).toHaveBeenCalledTimes(1);
    });
});
