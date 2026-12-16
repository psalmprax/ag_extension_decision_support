import { withExternalCacheLease } from '@/services/externalCacheLease';
import { getCache } from '@/services/cacheService';

jest.mock('@/services/cacheService', () => ({ getCache: jest.fn() }));

const evaluate = jest.fn();
const options = jest.fn(() => ({ eval: evaluate }));
const redis = { isReady: true, withCommandOptions: options };
const mockCache = jest.mocked(getCache);

describe('external cache distributed ownership', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    options.mockReturnValue({ eval: evaluate });
    mockCache.mockReturnValue(redis as unknown as ReturnType<typeof getCache>);
    redis.isReady = true;
  });

  function execute(load = jest.fn(async () => ({ value: 7 })), signal = new AbortController().signal) {
    const local = jest.fn(async () => ({ value: 8 }));
    const hit = jest.fn();
    const result = withExternalCacheLease('ext:example:hash', 60, signal, load, local, hit);
    return { result, load, local, hit };
  }

  it('returns a shared cache hit without using upstream quota or local fallback', async () => {
    evaluate.mockResolvedValueOnce(['hit', '{"value":3}']);
    const { result, load, local, hit } = execute();
    await expect(result).resolves.toEqual({ value: 3 });
    expect(load).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
    expect(hit).toHaveBeenCalledTimes(1);
    expect(options).toHaveBeenCalledWith({ abortSignal: expect.any(AbortSignal) });
  });

  it('publishes only with the acquired ownership token and releases by the same token', async () => {
    evaluate.mockResolvedValueOnce(['owner']).mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const { result, load } = execute();
    await expect(result).resolves.toEqual({ value: 7 });
    expect(load).toHaveBeenCalledTimes(1);
    const acquire = evaluate.mock.calls[0][1];
    const publish = evaluate.mock.calls[1][1];
    const release = evaluate.mock.calls[2][1];
    expect(acquire.keys).toEqual(['ext:example:hash', 'ext:example:hash:lease']);
    expect(publish.arguments).toEqual([acquire.arguments[0], '{"value":7}', '60']);
    expect(release.arguments).toEqual([acquire.arguments[0]]);
  });

  it('rejects an expired owner instead of returning or republishing its result', async () => {
    evaluate.mockResolvedValueOnce(['owner']).mockResolvedValueOnce(0).mockResolvedValueOnce(0);
    await expect(execute().result).rejects.toThrow('lease expired');
    expect(evaluate).toHaveBeenCalledTimes(3);
  });

  it('never falls back to another upstream fetch after an uncertain acquisition', async () => {
    evaluate.mockRejectedValueOnce(new Error('Redis connection lost'));
    const { result, load, local } = execute();
    await expect(result).rejects.toThrow('Redis connection lost');
    expect(load).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
  });

  it('does not publish an aborted owner and still attempts compare-and-delete cleanup', async () => {
    evaluate.mockResolvedValueOnce(['owner']).mockResolvedValueOnce(1);
    const controller = new AbortController();
    const load = jest.fn(async () => {
      controller.abort(new Error('cancelled'));
      return { value: 7 };
    });
    await expect(execute(load, controller.signal).result).rejects.toThrow('cancelled');
    expect(evaluate).toHaveBeenCalledTimes(2);
    expect(evaluate.mock.calls[1][1].keys).toEqual(['ext:example:hash:lease']);
  });

  it('refuses coordination when Redis exists but is not ready', async () => {
    redis.isReady = false;
    const { result, load, local } = execute();
    await expect(result).rejects.toThrow('coordination unavailable');
    expect(load).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
  });

  it('uses the existing local path when no Redis client exists', async () => {
    mockCache.mockReturnValue(null);
    const { result, load, local } = execute();
    await expect(result).resolves.toEqual({ value: 8 });
    expect(load).not.toHaveBeenCalled();
    expect(local).toHaveBeenCalledTimes(1);
  });
});
