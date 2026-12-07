const store = new Map<string, { value: string; ttl?: number }>();
// These tests cover price handling once each source's licence rights are recorded in the registry
// (data_source_policies); without them the prices are withheld (see the landing test).
jest.mock('../services/dataSourceRegistryService', () => ({
    assessSourceUseWithRegistry: jest.fn(async (sourceId: string, use: string) => ({
        sourceId, use, allowed: true, policy: null, reason: 'Rights recorded for this test.', attribution: null,
    })),
}));
jest.mock('../services/cacheService', () => ({
    cacheGet: jest.fn(async (key: string) => store.get(key)?.value ?? null),
    cacheSet: jest.fn(async (key: string, value: string, ttl?: number) => { store.set(key, { value, ttl }); return true; }),
}));
jest.mock('../services/prismaService', () => ({ getPrisma: jest.fn() }));
jest.mock('../services/priceHistoryService', () => ({ recordPriceSnapshot: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { marketPriceService, type MarketPrice } from '../services/marketPriceService';
import { logger } from '../utils/logger';

const row = (dataStatus: MarketPrice['dataStatus']): MarketPrice => ({
    id: 'r1', crop: 'Maize', price: 'KES 40', trend: 'New', updatedAt: new Date('2026-11-16T06:00:00Z'),
    source: 'faostat_producer_prices', dataStatus, fetchedAt: '2026-11-16T06:00:00Z', exchangeRateSource: 'live', currency: 'KES',
});

describe('market price cache', () => {
    let fetchSpy: jest.SpyInstance;
    beforeEach(() => {
        store.clear();
        fetchSpy = jest.spyOn(marketPriceService, 'fetchLatestPrices');
    });
    afterEach(() => fetchSpy.mockRestore());

    it('fetches upstream once, then serves the cached rows (dates intact)', async () => {
        fetchSpy.mockResolvedValue([row('live')]);
        await marketPriceService.getLatestPrices(undefined, 'KE');
        const second = await marketPriceService.getLatestPrices(undefined, 'KE');
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(second[0].updatedAt).toBeInstanceOf(Date);
        expect(store.get('market-prices:v2:KE')?.ttl).toBe(6 * 60 * 60);
    });

    it('keeps estimates only briefly so a recovered upstream is used soon', async () => {
        fetchSpy.mockResolvedValue([row('estimated')]);
        await marketPriceService.getLatestPrices(undefined, 'NG');
        expect(store.get('market-prices:v2:NG')?.ttl).toBe(30 * 60);
    });

    it('lets concurrent cold requests share one upstream fetch', async () => {
        let release!: (rows: MarketPrice[]) => void;
        fetchSpy.mockReturnValue(new Promise<MarketPrice[]>(resolve => { release = resolve; }));
        const pending = [1, 2, 3].map(() => marketPriceService.getLatestPrices(undefined, 'UG'));
        release([row('live')]);
        const results = await Promise.all(pending);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(results.every(r => r[0].crop === 'Maize')).toBe(true);
    });

    it('does not cache a failed fetch', async () => {
        fetchSpy.mockRejectedValueOnce(new Error('upstream down')).mockResolvedValueOnce([row('live')]);
        await expect(marketPriceService.getLatestPrices(undefined, 'TZ')).rejects.toThrow('upstream down');
        await expect(marketPriceService.getLatestPrices(undefined, 'TZ')).resolves.toHaveLength(1);
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    describe('lookup budget', () => {
        const flush = () => new Promise(resolve => setImmediate(resolve));
        beforeEach(() => { process.env.MARKET_PRICE_BUDGET_MS = '20'; });
        afterEach(() => { delete process.env.MARKET_PRICE_BUDGET_MS; });

        it('shows no prices when upstream is slow, then serves the live rows', async () => {
            let release!: (rows: MarketPrice[]) => void;
            fetchSpy.mockReturnValue(new Promise<MarketPrice[]>(resolve => { release = resolve; }));

            expect(await marketPriceService.getLatestPrices(undefined, 'Kenya')).toEqual([]);

            release([row('live')]);
            await flush();
            const second = await marketPriceService.getLatestPrices(undefined, 'Kenya');
            expect(second[0].crop).toBe('Maize');
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        });

        it('never fills a slow lookup with made-up prices, in any country', async () => {
            fetchSpy.mockReturnValue(new Promise<MarketPrice[]>(() => undefined));
            for (const country of ['Kenya', 'Uganda', 'United States', 'Spain']) {
                expect(await marketPriceService.getLatestPrices(undefined, country)).toEqual([]);
            }
        });

        it('logs a background failure after the budget instead of surfacing it', async () => {
            let fail!: (error: Error) => void;
            fetchSpy.mockReturnValue(new Promise<MarketPrice[]>((_, reject) => { fail = reject; }));
            expect(await marketPriceService.getLatestPrices(undefined, 'Tanzania')).toEqual([]);

            fail(new Error('FAOSTAT timeout'));
            await flush();
            expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Background market price fetch for Tanzania failed: FAOSTAT timeout'));
        });
    });
});
