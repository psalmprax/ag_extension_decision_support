// The real-backend browser tests point FAOSTAT at a stand-in; a deployed site calls FAO itself.
jest.mock('@/services/dataSourceRegistryService', () => ({
    assessSourceUseWithRegistry: jest.fn(async (sourceId: string, use: string) => ({
        sourceId, use, allowed: true, policy: null, reason: 'Rights recorded for this test.', attribution: null,
    })),
}));
jest.mock('@/services/cacheService', () => ({ cacheGet: jest.fn(async () => null), cacheSet: jest.fn(async () => true) }));
jest.mock('@/services/externalApiGuard', () => ({ rateLimitedFetch: jest.fn((_api: string, _key: string, fetchFn: () => Promise<unknown>) => fetchFn()) }));
jest.mock('@/services/prismaService', () => ({ getPrisma: jest.fn() }));
jest.mock('@/services/priceHistoryService', () => ({ recordPriceSnapshot: jest.fn(async () => undefined) }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn(async () => ({ data: { data: [] } })) } }));

import axios from 'axios';

const calledUrls = () => (axios.get as jest.Mock).mock.calls.map(([url]) => String(url));

describe('where producer prices are fetched from', () => {
    const env = { ...process.env };
    afterEach(() => { process.env = { ...env }; jest.clearAllMocks(); });

    it('is FAO’s own API unless told otherwise', async () => {
        delete process.env.FAOSTAT_API_BASE_URL;
        const { marketPriceService } = await import('@/services/marketPriceService');
        await marketPriceService.fetchLandingSnapshot('Kenya');
        expect(calledUrls().length).toBeGreaterThan(0);
        expect(calledUrls().every(url => url === 'https://fenixservices.fao.org/faostat/api/v1/en/data/PP')).toBe(true);
    });

    it('in production, ignores an address that is not an https fao.org one', async () => {
        process.env.NODE_ENV = 'production';
        process.env.FAOSTAT_API_BASE_URL = 'http://127.0.0.1:3320/faostat/api/v1/en/data';
        const { marketPriceService } = await import('@/services/marketPriceService');
        await marketPriceService.fetchLandingSnapshot('Kenya');
        expect(calledUrls().every(url => url === 'https://fenixservices.fao.org/faostat/api/v1/en/data/PP')).toBe(true);
    });

    it('in production, follows FAO moving its API within fao.org', async () => {
        process.env.NODE_ENV = 'production';
        process.env.FAOSTAT_API_BASE_URL = 'https://data.fao.org/faostat/v2/en/data';
        const { marketPriceService } = await import('@/services/marketPriceService');
        await marketPriceService.fetchLandingSnapshot('Kenya');
        expect(calledUrls().length).toBeGreaterThan(0);
        expect(calledUrls().every(url => url === 'https://data.fao.org/faostat/v2/en/data/PP')).toBe(true);
    });

    it('is the stand-in when FAOSTAT_API_BASE_URL names one', async () => {
        process.env.FAOSTAT_API_BASE_URL = 'http://127.0.0.1:3320/faostat/api/v1/en/data/';
        const { marketPriceService } = await import('@/services/marketPriceService');
        await marketPriceService.fetchLandingSnapshot('Kenya');
        expect(calledUrls().length).toBeGreaterThan(0);
        expect(calledUrls().every(url => url === 'http://127.0.0.1:3320/faostat/api/v1/en/data/PP')).toBe(true);
    });
});
