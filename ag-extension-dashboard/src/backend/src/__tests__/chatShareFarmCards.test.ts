jest.mock('../services/databaseService', () => ({
  query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
}));
jest.mock('../services/weatherService', () => ({
  WeatherService: { getByCoordinates: jest.fn(), getByLocation: jest.fn() },
}));
jest.mock('../services/openMeteoSoilService', () => ({
  OpenMeteoSoilService: { fetchSnapshot: jest.fn() },
}));

import { query } from '../services/databaseService';
import { WeatherService } from '../services/weatherService';
import { OpenMeteoSoilService } from '../services/openMeteoSoilService';
import { buildSharedCard, ShareError, shareFallbackContent } from '../services/chat/sharedCards';
import { sharedAlert, sharedConditions, sharedLocation, sharedVisit } from '../services/chat/sharedFarmCards';

const mockQuery = query as jest.Mock;
const getByCoordinates = WeatherService.getByCoordinates as jest.Mock;
const getByLocation = WeatherService.getByLocation as jest.Mock;
const fetchSnapshot = OpenMeteoSoilService.fetchSnapshot as jest.Mock;
const OFFICER = { userId: 'officer-1', role: 'extension_officer' } as Parameters<typeof buildSharedCard>[0];
const FARMER = 'farmer-1';
const ALERT_ID = '22222222-2222-4222-8222-222222222222';
const VISIT_ID = '33333333-3333-4333-8333-333333333333';

/** Answers each query by the first pattern its SQL contains. */
function rowsFor(table: Array<[string, unknown[]]>): void {
  mockQuery.mockImplementation(async (sql: string) => ({ rows: table.find(([pattern]) => sql.includes(pattern))?.[1] ?? [], rowCount: 0 }));
}

const alertRow = (overrides: Record<string, unknown> = {}) => ({
  type: 'crop_stress',
  severity: 'medium',
  title: 'Less green than normal: North plot (maize)',
  location: 'Nakuru',
  details: { fieldId: 'field-1', crop: 'maize', rainfall: { percentOfAverage: 62 } },
  notify_farmers: false,
  triggered_at: '2026-11-28T06:00:00.000Z',
  ...overrides,
});

beforeEach(() => {
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  getByCoordinates.mockReset();
  getByLocation.mockReset();
  fetchSnapshot.mockReset();
});

describe('a shared alert', () => {
  it('is read only for the chat farmer, and names their field and the low rain', async () => {
    rowsFor([['FROM alerts', [alertRow()]], ['FROM fields', [{ name: 'North plot' }]]]);
    const card = await sharedAlert(ALERT_ID, FARMER);
    expect(card).toMatchObject({ kind: 'alert', alertType: 'crop_stress', crop: 'maize', field: 'North plot', lessRain: true, headline: null });
    const [alertSql, alertParams] = mockQuery.mock.calls[0];
    expect(alertSql).toContain('$2 = ANY(affected_farmers)');
    expect(alertParams).toEqual([ALERT_ID, FARMER]);
    expect(mockQuery.mock.calls[1][1]).toEqual(['field-1', FARMER]);
  });

  it('treats an alert about other farmers as not found', async () => {
    await expect(sharedAlert(ALERT_ID, FARMER)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('keeps an outbreak as facts, never the staff description', async () => {
    rowsFor([['FROM alerts', [alertRow({ type: 'outbreak', severity: 'high', details: { crop: 'maize', disease: 'Maize streak virus', district: 'Nakuru' } })]]]);
    const card = await sharedAlert(ALERT_ID, FARMER);
    expect(card).toMatchObject({ alertType: 'outbreak', disease: 'Maize streak virus', place: 'Nakuru', headline: null });
    expect(JSON.stringify(card)).not.toContain('diagnoses from');
  });

  it("carries an officer's reviewed alert by its headline only when it was meant for farmers", async () => {
    rowsFor([['FROM alerts', [alertRow({ details: { reviewOf: 'a-1' }, title: 'Check your maize this week', notify_farmers: true })]]]);
    expect(await sharedAlert(ALERT_ID, FARMER)).toMatchObject({ alertType: 'other', headline: 'Check your maize this week', field: null });
    rowsFor([['FROM alerts', [alertRow({ type: 'system', notify_farmers: false })]]]);
    expect(await sharedAlert(ALERT_ID, FARMER)).toMatchObject({ alertType: 'other', headline: null });
  });

  it('leaves out text the safety check flags', async () => {
    rowsFor([['FROM alerts', [alertRow({ type: 'weather', details: { condition: 'Spray 5 L/ha of paraquat now', date: '2026-12-02', rainMm: 40 } })]]]);
    const card = await sharedAlert(ALERT_ID, FARMER);
    expect(card).toMatchObject({ alertType: 'weather', date: '2026-12-02', rainMm: 40 });
    expect(card.condition).toBeNull();
  });
});

describe('a shared visit', () => {
  it('is read only for the chat farmer', async () => {
    rowsFor([['FROM visits', [{ visit_type: 'follow_up', status: 'scheduled', scheduled_at: '2026-12-03T08:00:00.000Z', completed_at: null, follow_up_date: '2026-12-17T00:00:00.000Z' }]]]);
    expect(await sharedVisit(VISIT_ID, FARMER)).toEqual({
      kind: 'visit', scheduledAt: '2026-12-03T08:00:00.000Z', visitType: 'follow_up', status: 'scheduled', completedAt: null, followUpDate: '2026-12-17',
    });
    expect(mockQuery.mock.calls[0][1]).toEqual([VISIT_ID, FARMER]);
  });

  it("treats someone else's visit as not found", async () => {
    await expect(sharedVisit(VISIT_ID, FARMER)).rejects.toBeInstanceOf(ShareError);
  });
});

describe('shared field conditions', () => {
  const forecast = [
    { date: '2026-12-01', condition: 'Light rain', minTemp: 14.4, maxTemp: 25.6, precipitationMm: 3 },
    { date: '2026-12-02', condition: 'Clear', minTemp: 13, maxTemp: 27, precipitationMm: 0 },
    { date: '2026-12-03', condition: 'Clear', minTemp: 13, maxTemp: 28, precipitationMm: 0 },
    { date: '2026-12-04', condition: 'Clear', minTemp: 13, maxTemp: 28, precipitationMm: 0 },
  ];

  it('gives the next three days and the modelled soil at the farm', async () => {
    rowsFor([['FROM farmers', [{ region: 'Nakuru', location_lat: '-0.3031', location_lng: '36.08' }]]]);
    getByCoordinates.mockResolvedValue({ forecast, source: 'Open-Meteo' });
    fetchSnapshot.mockResolvedValue({ soilMoisture: { avgTop9cm: 0.2875 }, soilTemperature: { avgTop6cm: 21.4 }, fetchedAt: '2026-12-01T06:00:00.000Z' });
    const card = await sharedConditions(FARMER);
    expect(getByCoordinates).toHaveBeenCalledWith(-0.3031, 36.08, 3);
    expect(card.forecast).toEqual([
      { date: '2026-12-01', condition: 'Light rain', minC: 14, maxC: 26, rainMm: 3 },
      { date: '2026-12-02', condition: 'Clear', minC: 13, maxC: 27, rainMm: 0 },
      { date: '2026-12-03', condition: 'Clear', minC: 13, maxC: 28, rainMm: 0 },
    ]);
    expect(card).toMatchObject({ place: 'Nakuru', forecastSource: 'Open-Meteo', soil: { moisturePct: 28.8, temperatureC: 21.4 } });
  });

  it('leaves out what cannot be had rather than filling it in', async () => {
    rowsFor([['FROM farmers', [{ region: 'Nakuru', location_lat: null, location_lng: null }]]]);
    getByLocation.mockRejectedValue(new Error('Forecast service down'));
    const card = await sharedConditions(FARMER);
    expect(getByLocation).toHaveBeenCalledWith('Nakuru', 3);
    expect(fetchSnapshot).not.toHaveBeenCalled();
    expect(card).toMatchObject({ forecast: [], soil: null, forecastSource: null });
  });

  it('refuses a farmer who cannot be found', async () => {
    await expect(sharedConditions(FARMER)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('a shared place', () => {
  it('keeps about a metre of precision and a whole-metre accuracy', () => {
    expect(sharedLocation({ lat: -0.303123456, lng: 36.080987654, accuracy: 12.6 })).toMatchObject({ kind: 'location', lat: -0.30312, lng: 36.08099, accuracyM: 13 });
    expect(sharedLocation({ lat: 1, lng: 2 }).accuracyM).toBeNull();
  });
});

describe('building cards about the chat farmer', () => {
  it("reads alerts, visits and conditions for the chat's farmer, never one named in the share", async () => {
    await expect(buildSharedCard(OFFICER, { kind: 'visit', id: VISIT_ID }, FARMER)).rejects.toMatchObject({ statusCode: 404 });
    expect(mockQuery.mock.calls[0][1]).toEqual([VISIT_ID, FARMER]);
    expect(await buildSharedCard(OFFICER, { kind: 'location', lat: 1, lng: 2 }, FARMER)).toMatchObject({ kind: 'location', lat: 1, lng: 2 });
  });

  it('says what was shared when the message has no words', () => {
    expect(shareFallbackContent({ kind: 'location', lat: 1, lng: 2, accuracyM: null, sharedAt: '' })).toBe('Shared a place');
    expect(shareFallbackContent({ kind: 'conditions', place: null, builtAt: '', soil: null, forecast: [], forecastSource: null })).toBe('Shared field conditions');
  });
});
