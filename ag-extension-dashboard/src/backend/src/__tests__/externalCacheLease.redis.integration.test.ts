import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { withExternalCacheLease } from '@/services/externalCacheLease';
import { acquireExternalQuota } from '@/services/externalQuota';
import { getCache } from '@/services/cacheService';

jest.mock('@/services/cacheService', () => ({ getCache: jest.fn() }));

const url = process.env.EXTERNAL_CACHE_TEST_REDIS_URL;
const mockCache = jest.mocked(getCache);
const prefix = 'test:external:' + randomUUID();
const keys = new Set<string>();
function key() {
  const value = prefix + ':{' + randomUUID() + '}';
  keys.add(value); keys.add(value + ':lease');
  return value;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const signal = () => AbortSignal.timeout(8_000);
const local = async () => { throw new Error('Unexpected local fallback'); };

(url ? describe : describe.skip)('external coordination on real Redis', () => {
  let a: ReturnType<typeof createClient>;
  let b: ReturnType<typeof createClient>;
  beforeAll(async () => {
    const make = () => createClient({ url, socket: { connectTimeout: 2_000, reconnectStrategy: false } });
    a = make(); b = make();
    a.on('error', () => {}); b.on('error', () => {});
    await Promise.all([a.connect(), b.connect()]);
  }, 10_000);
  afterAll(async () => {
    try {
      if (a?.isReady && keys.size) await a.del([...keys]);
    } finally {
      if (a?.isOpen) a.destroy();
      if (b?.isOpen) b.destroy();
    }
  });
  const bind = (client: ReturnType<typeof createClient>) =>
    mockCache.mockReturnValue(client as unknown as ReturnType<typeof getCache>);

  it('coalesces independent connections while the first owner is actively retrieving', async () => {
    const k = key(), entered = deferred(), release = deferred();
    const firstLoad = jest.fn(async () => { entered.resolve(); await release.promise; return { rainfall: 17 }; });
    const secondLoad = jest.fn(async () => ({ rainfall: 99 }));
    bind(a);
    const first = withExternalCacheLease(k, 30, signal(), firstLoad, local, () => {});
    await Promise.race([entered.promise, first.then(() => { throw new Error('Owner did not enter'); })]);
    // Observe the actual Redis reply rather than racing the owner's completion.
    const busy = deferred();
    const observer = {
      isReady: true,
      withCommandOptions: (options: Parameters<typeof b.withCommandOptions>[0]) => {
        const client = b.withCommandOptions(options);
        return { eval: async (...args: Parameters<typeof client.eval>) => {
          const result = await client.eval(...args);
          if (Array.isArray(result) && result[0] === 'busy') busy.resolve();
          return result;
        } };
      },
    };
    mockCache.mockReturnValue(observer as unknown as ReturnType<typeof getCache>);
    const second = withExternalCacheLease(k, 30, signal(), secondLoad, local, () => {});
    try {
      await Promise.race([busy.promise, second.then(() => { throw new Error('Follower never encountered an active lease'); })]);
      expect(secondLoad).not.toHaveBeenCalled();
    } finally { release.resolve(); }
    await expect(Promise.all([first, second])).resolves.toEqual([{ rainfall: 17 }, { rainfall: 17 }]);
    expect(firstLoad).toHaveBeenCalledTimes(1);
    expect(secondLoad).not.toHaveBeenCalled();
    expect(await b.get(k + ':lease')).toBeNull();
    expect(await b.ttl(k)).toBeGreaterThan(0);
  }, 12_000);

  it('cancels a waiting follower without releasing the active owner lease', async () => {
    const k = key(), entered = deferred(), release = deferred();
    bind(a);
    const first = withExternalCacheLease(k, 30, signal(), async () => {
      entered.resolve(); await release.promise; return 'owner';
    }, local, () => {});
    await Promise.race([entered.promise, first.then(() => { throw new Error('Owner did not enter'); })]);
    try {
      const owner = await a.get(k + ':lease');
      expect(owner).not.toBeNull();
      bind(b);
      const followerLoad = jest.fn(async () => 'follower');
      await expect(withExternalCacheLease(k, 30, AbortSignal.timeout(600), followerLoad, local, () => {})).rejects.toThrow();
      expect(followerLoad).not.toHaveBeenCalled();
      expect(await b.get(k + ':lease')).toBe(owner);
      expect(await b.get(k)).toBeNull();
    } finally { release.resolve(); }
    await expect(first).resolves.toBe('owner');
    expect(await b.get(k)).toBe('"owner"');
  }, 12_000);

  it('rejects a stale owner and preserves a successor result after forced lease loss', async () => {
    const k = key(), entered = deferred(), release = deferred();
    bind(a);
    const stale = withExternalCacheLease(k, 30, signal(), async () => {
      entered.resolve(); await release.promise; return 'stale';
    }, local, () => {});
    const rejected = expect(stale).rejects.toThrow('lease expired');
    await entered.promise;
    try {
      // Model lease loss using only this test's unique key.
      await b.del(k + ':lease');
      bind(b);
      await expect(withExternalCacheLease(k, 30, signal(), async () => 'current', local, () => {})).resolves.toBe('current');
    } finally { release.resolve(); }
    await rejected;
    expect(await b.get(k)).toBe('"current"');
  }, 12_000);

  it('releases failed owner work without caching the failure', async () => {
    const k = key();
    bind(a);
    await expect(withExternalCacheLease(k, 30, signal(), async () => { throw new Error('provider failed'); }, local, () => {})).rejects.toThrow('provider failed');
    expect(await b.get(k)).toBeNull();
    expect(await b.get(k + ':lease')).toBeNull();
    bind(b);
    await expect(withExternalCacheLease(k, 30, signal(), async () => 3, local, () => {})).resolves.toBe(3);
  });

  it('enforces a shared quota atomically across independent connections', async () => {
    const k = key();
    bind(a);
    const first = acquireExternalQuota(k, 30_000, 2, signal());
    bind(b);
    const second = acquireExternalQuota(k, 30_000, 2, signal());
    const third = acquireExternalQuota(k, 30_000, 2, signal());
    const results = await Promise.all([first, second, third]);
    expect(results.filter(Boolean)).toHaveLength(2);
    expect(await a.get(k)).toBe('3');
    expect(await b.pTTL(k)).toBeGreaterThan(0);
  });

  it('repairs an old counter missing its expiry without resetting usage', async () => {
    const k = key();
    await a.set(k, '4');
    bind(b);
    await expect(acquireExternalQuota(k, 30_000, 4, signal())).resolves.toBe(false);
    expect(await a.get(k)).toBe('5');
    expect(await a.pTTL(k)).toBeGreaterThan(0);
  });
});
