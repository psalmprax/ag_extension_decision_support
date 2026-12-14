// These tests cover price handling once each source's licence rights are recorded in the registry
// (data_source_policies); without them the prices are withheld (see the landing test).
jest.mock('@/services/dataSourceRegistryService', () => ({
    assessSourceUseWithRegistry: jest.fn(async (sourceId: string, use: string) => ({
        sourceId, use, allowed: true, policy: null, reason: 'Rights recorded for this test.', attribution: null,
    })),
}));
jest.mock('@/services/cacheService', () => ({
    cacheGet: jest.fn(async () => null),
    cacheSet: jest.fn(async () => true),
}));
jest.mock('@/services/externalApiGuard', () => ({ rateLimitedFetch: jest.fn() }));
jest.mock('@/services/prismaService', () => ({ getPrisma: jest.fn() }));
jest.mock('@/services/priceHistoryService', () => ({
    recordPriceSnapshot: jest.fn(async () => undefined),
}));
jest.mock('@/utils/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { cacheSet } from '@/services/cacheService';
import { rateLimitedFetch } from '@/services/externalApiGuard';
import { assessSourceUseWithRegistry } from '@/services/dataSourceRegistryService';
import { isPriceCountrySupported, marketPriceService } from '../services/marketPriceService';

const mockFetch = rateLimitedFetch as unknown as jest.Mock;
const mockCacheSet = cacheSet as unknown as jest.Mock;

const currentYear = String(new Date().getFullYear());
const lastYear = String(Number(currentYear) - 1);
const yearBefore = String(Number(currentYear) - 2);

const faoRow = (itemCode: string, value: number, year: string) => ({
    area: 'Kenya',
    item: itemCode,
    item_code: itemCode,
    element: '5532',
    year,
    unit: 'USD/tonne',
    value: String(value),
    flag: '',
});

/** Decode the complete structured producer-price key, including the probed year. */
function respondByYear(rowsByYear: Record<string, ReturnType<typeof faoRow>[]>): void {
    mockFetch.mockImplementation(async (_source: string, cacheKey: string) => {
        const [kind, _endpoint, _area, _items, year] = JSON.parse(cacheKey) as [string, string, string, string[], string];
        if (kind !== 'pp') throw new Error('Unexpected price request');
        return rowsByYear[year] ?? [];
    });
}

describe('landing producer prices', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('quotes the newest published year in native USD with a year-on-year change', async () => {
        respondByYear({
            [lastYear]: [
                faoRow('0112', 400, lastYear),
                faoRow('01591', 900, lastYear),
                faoRow('0115', 320, lastYear),
            ],
            [yearBefore]: [
                faoRow('0112', 380, yearBefore),
                faoRow('01591', 900, yearBefore),
                faoRow('0115', 320, yearBefore),
            ],
        });

        const snapshot = await marketPriceService.getLandingPrices('Kenya');

        expect(snapshot.dataStatus).toBe('live');
        // The current year is empty upstream; the card must show the real published year.
        expect(snapshot.period).toBe(lastYear);
        expect(snapshot.prices.map(price => price.cropCode)).toEqual(['0112', '01591', '0115']);

        const maize = snapshot.prices[0];
        expect(maize).toMatchObject({
            crop: 'Maize (Corn)',
            usdPerTonne: 400,
            usdPerKg: 0.4,
            usdPerBag90kg: 36,
            yoyPct: 5.3,
        });
        expect(snapshot.prices[1].yoyPct).toBe(0);
    });

    it('never converts currency: the figures stay in producer-price USD', async () => {
        respondByYear({ [lastYear]: [faoRow('0112', 400, lastYear)] });

        const snapshot = await marketPriceService.getLandingPrices('Kenya');

        // 400 USD/tonne, not 400 x KES rate.
        expect(snapshot.prices[0].usdPerTonne).toBe(400);
        expect(snapshot.prices[0].usdPerBag90kg).toBe(36);
    });

    it('reports unavailable instead of inventing prices when upstream has none', async () => {
        respondByYear({});

        const snapshot = await marketPriceService.getLandingPrices('Ghana');

        expect(snapshot).toMatchObject({ prices: [], period: null, dataStatus: 'unavailable' });
        // Short cache so a recovered upstream is picked up soon.
        expect(mockCacheSet).toHaveBeenCalledWith(
            'market-prices:landing:v1:Ghana',
            expect.any(String),
            30 * 60
        );
    });

    it('shows no prices, and asks FAOSTAT nothing, while its licence rights are not recorded', async () => {
        jest.mocked(assessSourceUseWithRegistry).mockResolvedValueOnce({
            sourceId: 'faostat', use: 'commercial_service', allowed: false, policy: null,
            reason: 'No current, complete, administrator-reviewed publisher rights record permits this use.', attribution: null,
        });
        mockFetch.mockClear();

        const snapshot = await marketPriceService.getLandingPrices('Kenya');

        expect(snapshot).toMatchObject({ prices: [], period: null, dataStatus: 'unavailable' });
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('answers within the lookup budget when upstream outlasts it', async () => {
        const previousBudget = process.env.MARKET_PRICE_BUDGET_MS;
        process.env.MARKET_PRICE_BUDGET_MS = '25';
        // Each probe outlives the budget, as FAOSTAT does when it is slow. The
        // route used to hold the request until the app's 30 s timeout (408).
        mockFetch.mockImplementation(() => new Promise(resolve => {
            setTimeout(() => resolve([]), 60);
        }));

        try {
            const startedAt = Date.now();
            const snapshot = await marketPriceService.getLandingPrices('Kenya');

            expect(Date.now() - startedAt).toBeLessThan(1000);
            expect(snapshot).toMatchObject({ prices: [], period: null, dataStatus: 'unavailable' });
        } finally {
            // Let the shared background fetch settle so it cannot leak into later tests.
            await new Promise(resolve => setTimeout(resolve, 600));
            if (previousBudget === undefined) delete process.env.MARKET_PRICE_BUDGET_MS;
            else process.env.MARKET_PRICE_BUDGET_MS = previousBudget;
        }
    });

    it('drops unusable values rather than quoting them', async () => {
        respondByYear({
            [lastYear]: [faoRow('0112', 0, lastYear), faoRow('01591', 900, lastYear)],
        });

        const snapshot = await marketPriceService.getLandingPrices('Kenya');

        expect(snapshot.prices.map(price => price.cropCode)).toEqual(['01591']);
    });

    it('caches a live snapshot for six hours', async () => {
        respondByYear({ [lastYear]: [faoRow('0112', 400, lastYear)] });

        await marketPriceService.getLandingPrices('Kenya');

        expect(mockCacheSet).toHaveBeenCalledWith(
            'market-prices:landing:v1:Kenya',
            expect.any(String),
            6 * 60 * 60
        );
    });

    it('knows which countries have a configured feed', () => {
        expect(isPriceCountrySupported('Malawi')).toBe(true);
        expect(isPriceCountrySupported('Kenya')).toBe(true);
        expect(isPriceCountrySupported('Atlantis')).toBe(false);
    });
});
