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
        jest.useFakeTimers();
        redis.withCommandOptions.mockReturnValue({ eval: evaluate });
        jest.mocked(getCache).mockReturnValue(redis as unknown as ReturnType<typeof getCache>);
    });
    afterEach(() => jest.useRealTimers());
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
    it('takes ownership after release and reuses the newly published answer', async () => {
        evaluate.mockResolvedValueOnce(0).mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValueOnce(1);
        const x = execute(); x.reuse.mockResolvedValueOnce(cached);
        const result = x.run();
        await jest.advanceTimersByTimeAsync(1000);
        await expect(result).resolves.toEqual(cached);
        expect(x.reuse).toHaveBeenCalledTimes(1);
        expect(x.generate).not.toHaveBeenCalled();
        expect(evaluate).toHaveBeenCalledTimes(4);
    });
    it('bounds busy waiting, reads the database once, and preserves availability', async () => {
        evaluate.mockResolvedValue(0);
        const x = execute(); const result = x.run();
        await jest.advanceTimersByTimeAsync(4000);
        await expect(result).resolves.toEqual(fresh);
        expect(x.reuse).toHaveBeenCalledTimes(1);
        expect(x.generate).toHaveBeenCalledWith(false);
        expect(evaluate.mock.calls.length).toBeLessThanOrEqual(8);
    });
    it('preserves availability during Redis failure', async () => {
        evaluate.mockRejectedValueOnce(new Error('redis down'));
        const x = execute();
        await expect(x.run()).resolves.toEqual(fresh);
        expect(x.generate).toHaveBeenCalledWith(false);
    });
    it('renews only the owner token and stops after completion', async () => {
        evaluate.mockResolvedValue(1);
        const x = execute();
        let finish!: (value: FinalAnswer) => void;
        x.generate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const result = x.run();
        await jest.advanceTimersByTimeAsync(30_000);
        expect(evaluate.mock.calls.filter(call => String(call[0]).includes('PEXPIRE'))).toHaveLength(2);
        const token = evaluate.mock.calls[0][1].arguments[0];
        expect(evaluate.mock.calls[1][1].arguments).toEqual([token, '45000']);
        finish(fresh);
        await expect(result).resolves.toEqual(fresh);
        const count = evaluate.mock.calls.length;
        await jest.advanceTimersByTimeAsync(60_000);
        expect(evaluate).toHaveBeenCalledTimes(count);
    });
    it('stops renewing after ownership loss and never deletes the successor token', async () => {
        evaluate.mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValueOnce(0);
        const x = execute();
        let finish!: (value: FinalAnswer) => void;
        x.generate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const result = x.run();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(evaluate).toHaveBeenCalledTimes(2);
        finish(fresh);
        await expect(result).resolves.toEqual(fresh);
        expect(evaluate.mock.calls[2][1].arguments).toEqual([evaluate.mock.calls[0][1].arguments[0]]);
    });
    it('releases ownership even when generation rejects without repeating generation', async () => {
        evaluate.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
        const x = execute(); x.generate.mockRejectedValueOnce(new Error('generation failed'));
        await expect(x.run()).rejects.toThrow('generation failed');
        expect(evaluate).toHaveBeenCalledTimes(2);
        expect(x.generate).toHaveBeenCalledTimes(1);
    });
});
