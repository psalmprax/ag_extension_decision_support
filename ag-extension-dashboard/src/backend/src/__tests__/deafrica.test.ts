jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn() } }));
jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));

import axios from 'axios';
import { query } from '@/services/databaseService';
import { parseFeatureInfo, readPoint } from '@/services/deafrica/deafricaClient';
import { baselineDates, monthRainfall, worldCereal2021 } from '@/services/deafrica/satelliteFacts';

const mockGet = axios.get as jest.Mock;
const mockQuery = query as jest.Mock;
const featureInfo = (time: string, bands: Record<string, unknown>, dates: string[] = []) => ({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: { lat: -11.46, lon: 34.02, time, bands, data_available_for_dates: dates } }],
});

/**
 * WorldCereal answers as ows.digitalearth.africa gave them for central Kampala (0.3476, 32.5825) on
 * 30 November 2026: classification is a labelled class, not a number, and there is no confidence band.
 */
const worldCerealAnswer = (classification: Record<string, string>, season: string) => ({
    type: 'FeatureCollection',
    features: [{
        type: 'Feature',
        properties: {
            data: [{ time: '2020-11-05 00:00:00 UTC', bands: { classification } }],
            lon: 32.58251666543317, lat: 0.3476166666666284,
            data_available_for_dates: ['1970-01-01'],
            data_links: [`http://deafrica-input-datasets.s3-website-ap-southeast-2.amazonaws.com/?prefix=esa_worldcereal/${season}/12048/2021`],
        },
        geometry: { type: 'Point', coordinates: [32.5825, 0.3476] },
    }],
});
const LULC = 'Land Use/Land Cover class';

beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockReset();
});

describe('Digital Earth Africa point values', () => {
    it('read the pixel’s date, bands and dates, in either answer layout', () => {
        expect(parseFeatureInfo(featureInfo('2026-10-01T00:00:00Z', { rainfall: 23.4 }, ['2026-10-01', '2025-10-01']))).toEqual({
            date: '2026-10-01', bands: { rainfall: 23.4 }, availableDates: ['2025-10-01', '2026-10-01'],
        });
        const nested = { features: [{ properties: { data: [{ time: '2026-10-01', bands: { ndvi_std_anomaly: -1.4, ndvi_mean: 'n/a' } }] } }] };
        expect(parseFeatureInfo(nested)).toEqual({ date: '2026-10-01', bands: { ndvi_std_anomaly: -1.4, ndvi_mean: null }, availableDates: [] });
        expect(parseFeatureInfo({ features: [] })).toEqual({ date: null, bands: {}, availableDates: [] });
    });

    it('keep a labelled class as its label, and an empty one as no answer', () => {
        expect(parseFeatureInfo(worldCerealAnswer({ [LULC]: 'other land cover/use' }, 'temporarycrops/tc-annual')).bands)
            .toEqual({ classification: 'other land cover/use' });
        expect(parseFeatureInfo(worldCerealAnswer({}, 'maize/tc-maize-main')).bands).toEqual({ classification: null });
    });

    it('ask for the one pixel at the point, lat first as WMS 1.3.0 wants, and keep the answer', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
        mockGet.mockResolvedValueOnce({ data: featureInfo('2026-10-01', { rainfall: 23.4 }) });
        await readPoint('rainfall_chirps_monthly', -11.46, 34.02, '2026-10-01');
        const params = mockGet.mock.calls[0][1].params;
        expect(params).toEqual(expect.objectContaining({
            request: 'GetFeatureInfo', layers: 'rainfall_chirps_monthly', info_format: 'application/json', crs: 'EPSG:4326', time: '2026-10-01',
        }));
        const [minLat, minLng] = String(params.bbox).split(',').map(Number);
        expect(minLat).toBeCloseTo(-11.46, 3);
        expect(minLng).toBeCloseTo(34.02, 3);
        expect(mockQuery.mock.calls[1][0]).toMatch(/INSERT INTO satellite_readings/);
    });

    it('never fetch a past date twice', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ observed_on: '2016-10-01', bands: { rainfall: 50 }, available_dates: [], fetched_at: new Date('2020-01-01') }] });
        await expect(readPoint('rainfall_chirps_monthly', -11.46, 34.02, '2016-10-01')).resolves.toEqual(
            { date: '2016-10-01', bands: { rainfall: 50 }, availableDates: [] },
        );
        expect(mockGet).not.toHaveBeenCalled();
    });
});

describe('satellite facts', () => {
    it('compare a month with the same month of up to ten earlier years', () => {
        const dates = ['2014-10-01', '2015-10-01', '2016-10-01', '2025-10-01', '2026-10-01'];
        expect(baselineDates('2026-10-01', dates)).toEqual(['2025-10-01', '2016-10-01']);
        expect(baselineDates('2026-10-01', [])).toHaveLength(10);
    });

    it('give last month’s rain as a share of the average', async () => {
        mockQuery.mockResolvedValue({ rows: [] });
        mockGet
            .mockResolvedValueOnce({ data: featureInfo('2026-10-01', { rainfall: 20 }, ['2024-10-01', '2025-10-01', '2026-10-01']) })
            .mockResolvedValueOnce({ data: featureInfo('2025-10-01', { rainfall: 60 }) })
            .mockResolvedValueOnce({ data: featureInfo('2024-10-01', { rainfall: -9999 }) });
        await expect(monthRainfall(-11.46, 34.02)).resolves.toEqual({
            month: '2026-10', rainMm: 20, averageMm: 60, baselineYears: 1, percentOfAverage: 33, source: 'CHIRPS, Digital Earth Africa',
        });
    });

    it('read WorldCereal’s labelled classes as the map service gives them', async () => {
        mockQuery.mockResolvedValue({ rows: [] });
        // Central Kampala: not cropland, and the maize layer has no class there.
        mockGet
            .mockResolvedValueOnce({ data: worldCerealAnswer({ [LULC]: 'other land cover/use' }, 'temporarycrops/tc-annual') })
            .mockResolvedValueOnce({ data: worldCerealAnswer({}, 'maize/tc-maize-main') });
        await expect(worldCereal2021(0.3476, 32.5825)).resolves.toEqual({
            temporaryCrops: false, maizeMainSeason: null, source: 'ESA WorldCereal 2021, Digital Earth Africa',
        });
        // The other labels in the products' definitions: present, and no data.
        mockGet
            .mockResolvedValueOnce({ data: worldCerealAnswer({ [LULC]: 'temporary crops' }, 'temporarycrops/tc-annual') })
            .mockResolvedValueOnce({ data: worldCerealAnswer({ [LULC]: 'maize cropland' }, 'maize/tc-maize-main') });
        await expect(worldCereal2021(1.08, 34.17)).resolves.toMatchObject({ temporaryCrops: true, maizeMainSeason: true });
        mockGet
            .mockResolvedValueOnce({ data: worldCerealAnswer({ [LULC]: 'no data' }, 'temporarycrops/tc-annual') })
            .mockResolvedValueOnce({ data: worldCerealAnswer({ [LULC]: 'no data' }, 'maize/tc-maize-main') });
        await expect(worldCereal2021(1.09, 34.18)).resolves.toBeNull();
    });

    it('still read the raw class values 100 and 0', async () => {
        mockQuery.mockResolvedValue({ rows: [] });
        mockGet
            .mockResolvedValueOnce({ data: featureInfo('2021-01-01', { classification: 100 }) })
            .mockResolvedValueOnce({ data: featureInfo('2021-01-01', { classification: 0 }) });
        await expect(worldCereal2021(-11.46, 34.02)).resolves.toEqual({
            temporaryCrops: true, maizeMainSeason: false, source: 'ESA WorldCereal 2021, Digital Earth Africa',
        });
    });
});
