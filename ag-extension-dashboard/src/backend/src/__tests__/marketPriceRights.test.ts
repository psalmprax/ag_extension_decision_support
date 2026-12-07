jest.mock('@/services/cacheService', () => ({
  cacheGet: jest.fn(async () => null),
  cacheSet: jest.fn(async () => true),
}));
jest.mock('@/services/externalApiGuard', () => ({
  rateLimitedFetch: jest.fn(async (_api: string, _key: string, fetch: () => Promise<unknown>) => fetch()),
}));
jest.mock('@/services/dataSourceRegistryService', () => ({
  assessSourceUseWithRegistry: jest.fn(async (sourceId: string) => ({ allowed: sourceId === 'giews-fpma', reason: 'rights denied' })),
}));
jest.mock('axios', () => ({
  get: jest.fn(async (url: string) => {
    if (url.includes('open.er-api.com')) return { data: { rates: { KES: 130 } } };
    if (url.endsWith('/data/FP')) {
      return { data: { data: [{ value: '100', item: 'Maize', area: 'Nairobi', year: '2025' }] } };
    }
    return { data: { data: [] } };
  }),
}));
jest.mock('@/services/priceHistoryService', () => ({ recordPriceSnapshot: jest.fn(async () => undefined) }));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import axios from 'axios';
import { assessSourceUseWithRegistry } from '@/services/dataSourceRegistryService';
import { marketPriceService } from '@/services/marketPriceService';

describe('market-price provider-specific rights', () => {
  it('uses independently approved GIEWS prices when FAOSTAT is denied', async () => {
    const prices = await marketPriceService.fetchLatestPrices('Kenya');

    expect(prices).toHaveLength(1);
    expect(prices[0]?.source).toBe('giews_fpma');
    expect(assessSourceUseWithRegistry).toHaveBeenCalledWith('faostat', 'commercial_service');
    expect(assessSourceUseWithRegistry).toHaveBeenCalledWith('giews-fpma', 'commercial_service');
    expect(axios.get).toHaveBeenCalledWith(
      'https://fenixservices.fao.org/faostat/api/v1/en/data/FP',
      expect.any(Object),
    );
  });
});
