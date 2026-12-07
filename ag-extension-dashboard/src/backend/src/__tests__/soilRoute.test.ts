import express from 'express';
import request from 'supertest';
import { ChirpsRainfallService } from '@/services/data/chirpsRainfallService';
import soilRouter from '@/routes/soil';

jest.mock('@/middleware/authorize', () => ({
  authorize: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));
jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/services/soilGridsService', () => ({ SoilGridsService: { fetchBaseline: jest.fn() } }));
jest.mock('@/services/data/chirpsRainfallService', () => ({ ChirpsRainfallService: { getMonthly: jest.fn() } }));
jest.mock('@/services/openMeteoSoilService', () => ({ OpenMeteoSoilService: { fetchSnapshot: jest.fn() } }));
jest.mock('@/services/soilLabService', () => ({ soilLabService: {} }));
jest.mock('@/services/access/farmerScope', () => ({
  requireFarmerAccess: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));
jest.mock('@/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const app = express();
app.use('/soil', soilRouter);

describe('monthly rainfall route validation', () => {
  it('accepts a valid YYYY-MM month and passes it to the service', async () => {
    jest.mocked(ChirpsRainfallService.getMonthly).mockResolvedValue({
      source: 'CHIRPS v3 monthly Africa',
      dataStatus: 'unavailable',
      period: '2026-10',
      rainfallMm: null,
      location: { latitude: 6.5, longitude: 3.4 },
      resolution: '0.05 degrees (~5.5 km at the equator)',
      sourceUrl: 'https://example.test/data',
      attribution: 'CHIRPS v3',
      interpretation: 'Regional estimate.',
    });

    await request(app)
      .get('/soil/rainfall/chirps/monthly?lat=6.5&lon=3.4&month=2026-10')
      .expect(200);

    expect(ChirpsRainfallService.getMonthly).toHaveBeenCalledWith(6.5, 3.4, '2026-10');
  });
});
