import { query } from '@/services/databaseService';
import { agronomicSafetyGuard } from '@/services/security/agronomicSafetyGuard';
import { WeatherService } from '@/services/weatherService';
import { OpenMeteoSoilService } from '@/services/openMeteoSoilService';
import { ShareError } from '@/services/chat/shareError';
import { logger } from '@/utils/logger';
import type {
  SharedAlertCard,
  SharedConditionsCard,
  SharedLocationCard,
  SharedVisitCard,
} from '@/shared-api/chatShare';

/**
 * Cards about the chat's own farmer: an alert that names them, a visit with them, and their
 * field conditions now. Each is read from the server's records for that farmer only, so nothing
 * about another farmer can be shared into this chat.
 */

const SEVERITIES = new Set(['low', 'medium', 'high', 'critical']);
const FACT_TYPES = new Set(['crop_stress', 'outbreak', 'weather', 'harvest_rain']);

/** Free text kept only when it is short and the safety check passes it. */
const fact = (value: unknown, max = 120): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && text.length <= max && agronomicSafetyGuard.scanGeneratedAdvice(text).violations.length === 0 ? text : null;
};
const day = (value: unknown): string | null => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);
const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const iso = (value: Date | string | null): string | null => (value ? new Date(value).toISOString() : null);

interface AlertRow {
  type: string;
  severity: string | null;
  title: string;
  location: string | null;
  details: Record<string, unknown> | null;
  notify_farmers: boolean;
  triggered_at: Date | string | null;
}

/** An alert that names the chat's farmer, as its facts; staff descriptions never reach the card. */
export async function sharedAlert(alertId: string, farmerId: string): Promise<SharedAlertCard> {
  const { rows: [alert] } = await query<AlertRow>(
    `SELECT type, severity, title, location, details, notify_farmers, triggered_at
       FROM alerts WHERE id = $1 AND $2 = ANY(affected_farmers)`,
    [alertId, farmerId],
  );
  if (!alert) throw new ShareError('This alert is not about this farmer', 404);
  const details = alert.details ?? {};
  // An officer's reviewed alert keeps its type but carries their words, not the facts.
  const hasFacts = FACT_TYPES.has(alert.type) && !details.reviewOf;
  const card: SharedAlertCard = {
    kind: 'alert',
    alertType: hasFacts ? alert.type as SharedAlertCard['alertType'] : 'other',
    severity: SEVERITIES.has(alert.severity ?? '') ? alert.severity as SharedAlertCard['severity'] : null,
    issuedAt: iso(alert.triggered_at) ?? new Date().toISOString(),
    place: fact(alert.location, 100),
    crop: fact(details.crop, 60),
    disease: alert.type === 'outbreak' ? fact(details.disease, 150) : null,
    field: null,
    lessRain: false,
    date: day(details.date),
    harvestDate: day(details.harvestDate),
    condition: fact(details.condition, 60),
    rainMm: finite(details.rainMm),
    headline: !hasFacts && alert.notify_farmers ? fact(alert.title, 300) : null,
  };
  if (card.alertType === 'crop_stress' && typeof details.fieldId === 'string') {
    const { rows: [field] } = await query<{ name: string }>('SELECT name FROM fields WHERE id = $1 AND farmer_id = $2', [details.fieldId, farmerId]);
    card.field = fact(field?.name, 100);
    const rainfall = details.rainfall as { percentOfAverage?: unknown } | undefined;
    card.lessRain = finite(rainfall?.percentOfAverage) !== null && (rainfall?.percentOfAverage as number) < 100;
  }
  return card;
}

/** A visit with the chat's farmer; a visit with anyone else reads as not found. */
export async function sharedVisit(visitId: string, farmerId: string): Promise<SharedVisitCard> {
  const { rows: [visit] } = await query<{
    visit_type: string | null; status: string | null; scheduled_at: Date | string | null;
    completed_at: Date | string | null; follow_up_date: Date | string | null;
  }>(
    'SELECT visit_type, status, scheduled_at, completed_at, follow_up_date FROM visits WHERE id = $1 AND farmer_id = $2',
    [visitId, farmerId],
  );
  if (!visit) throw new ShareError('This visit is not with this farmer', 404);
  return {
    kind: 'visit',
    scheduledAt: iso(visit.scheduled_at),
    visitType: fact(visit.visit_type, 50) ?? 'routine',
    status: fact(visit.status, 50) ?? 'scheduled',
    completedAt: iso(visit.completed_at),
    followUpDate: visit.follow_up_date ? iso(visit.follow_up_date)?.slice(0, 10) ?? null : null,
  };
}

const FORECAST_DAYS = 3;

type Forecast = Awaited<ReturnType<typeof WeatherService.getByCoordinates>>;
type SoilSnapshot = Awaited<ReturnType<typeof OpenMeteoSoilService.fetchSnapshot>>;

/** The farm's own point, when it has one that reads as numbers. */
function farmPoint(farmer: { location_lat: string | null; location_lng: string | null }): { lat: number; lng: number } | null {
  if (farmer.location_lat === null || farmer.location_lng === null) return null;
  const lat = Number(farmer.location_lat);
  const lng = Number(farmer.location_lng);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

/** Modelled soil moisture (as a percentage of volume) and temperature near the surface. */
function soilReadings(soil: SoilSnapshot): SharedConditionsCard['soil'] {
  const moisture = finite(soil.soilMoisture.avgTop9cm);
  return { moisturePct: moisture === null ? null : Math.round(moisture * 1000) / 10, temperatureC: finite(soil.soilTemperature.avgTop6cm), fetchedAt: soil.fetchedAt };
}

const forecastDays = (weather: Forecast): SharedConditionsCard['forecast'] => weather.forecast.slice(0, FORECAST_DAYS).map(day => ({
  date: day.date,
  condition: fact(day.condition, 60) ?? '',
  minC: Math.round(day.minTemp),
  maxC: Math.round(day.maxTemp),
  rainMm: finite(day.precipitationMm),
}));

/**
 * The chat's farmer's field conditions now: the forecast for the farm (or its region) and the
 * modelled soil moisture and temperature at the farm. A part that cannot be had is left out,
 * never filled in.
 */
export async function sharedConditions(farmerId: string): Promise<SharedConditionsCard> {
  const { rows: [farmer] } = await query<{ region: string | null; location_lat: string | null; location_lng: string | null }>(
    'SELECT region, location_lat, location_lng FROM farmers WHERE id = $1',
    [farmerId],
  );
  if (!farmer) throw new ShareError('This farmer could not be found', 404);
  const point = farmPoint(farmer);
  const forecastFor = (): Promise<Forecast> => {
    if (point) return WeatherService.getByCoordinates(point.lat, point.lng, FORECAST_DAYS);
    return farmer.region ? WeatherService.getByLocation(farmer.region, FORECAST_DAYS) : Promise.reject(new Error('No place to forecast'));
  };
  const [weather, soil] = await Promise.allSettled([
    forecastFor(),
    point ? OpenMeteoSoilService.fetchSnapshot(point.lat, point.lng) : Promise.reject(new Error('The farm has no location')),
  ]);
  if (weather.status === 'rejected') logger.warn('Shared field conditions without a forecast:', weather.reason);
  if (soil.status === 'rejected' && point) logger.warn('Shared field conditions without soil readings:', soil.reason);

  return {
    kind: 'conditions',
    place: fact(farmer.region, 100),
    builtAt: new Date().toISOString(),
    soil: soil.status === 'fulfilled' ? soilReadings(soil.value) : null,
    forecast: weather.status === 'fulfilled' ? forecastDays(weather.value) : [],
    forecastSource: weather.status === 'fulfilled' ? fact(weather.value.source, 60) : null,
  };
}

/** A place the sender marked, to the nearest metre or so. */
export function sharedLocation(share: { lat: number; lng: number; accuracy?: number | null }): SharedLocationCard {
  const round = (value: number) => Math.round(value * 1e5) / 1e5;
  return {
    kind: 'location',
    lat: round(share.lat),
    lng: round(share.lng),
    accuracyM: share.accuracy === null || share.accuracy === undefined ? null : Math.round(share.accuracy),
    sharedAt: new Date().toISOString(),
  };
}
