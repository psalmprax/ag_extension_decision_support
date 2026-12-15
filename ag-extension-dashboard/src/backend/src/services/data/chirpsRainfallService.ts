import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { rateLimitedFetch, rateLimitedUncachedFetch } from '@/services/externalApiGuard';
import { assessSourceUseWithRegistry } from '@/services/dataSourceRegistryService';
import { logger } from '@/utils/logger';

const execFileAsync = promisify(execFile);
const CHIRPS_BASE =
  'https://data.chc.ucsb.edu/products/CHIRPS/v3.0/monthly/africa/tifs';
const GRID_RESOLUTION_DEGREES = 0.05;

export interface ChirpsMonthlyRainfall {
  source: 'CHIRPS v3 monthly Africa';
  dataStatus: 'regional_estimate' | 'unavailable';
  period: string;
  rainfallMm: number | null;
  location: { latitude: number; longitude: number };
  resolution: '0.05 degrees (~5.5 km at the equator)';
  sourceUrl: string;
  attribution: string;
  interpretation: string;
  reason?: string;
}

export function chirpsMonthlyUrl(month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error('month must be YYYY-MM');
  }
  const [year, mm] = month.split('-');
  return `${CHIRPS_BASE}/chirps-v3.0.${year}.${mm}.tif`;
}

/**
 * CHIRPS Africa monthly v3 is a 0.05-degree gridded rainfall estimate. It is not
 * a point gauge, and its pixels are not a validated plot-scale measurement.
 */
export function parseGdalXyzOutput(output: string): number {
  const values = output.trim().split(/\s+/);
  if (values.length < 3) throw new Error('GDAL returned no raster pixel');
  const rainfall = Number(values[values.length - 1]);
  if (!Number.isFinite(rainfall) || rainfall <= -900 || rainfall < 0 || rainfall > 2000) {
    throw new Error('CHIRPS pixel is missing or outside the valid rainfall range');
  }
  return Number(rainfall.toFixed(2));
}

function validateCoordinate(latitude: number, longitude: number): void {
  if (!Number.isFinite(latitude) || latitude < -40 || latitude > 40 ||
      !Number.isFinite(longitude) || longitude < -20 || longitude > 55) {
    throw new Error('CHIRPS v3 Africa supports coordinates within approximately 40°S–40°N, 20°W–55°E');
  }
}

function validateMonth(month: string): void {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('month must be YYYY-MM');
  const [year, mm] = month.split('-').map(Number);
  const requested = new Date(Date.UTC(year, mm - 1, 1));
  const now = new Date();
  const currentMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  if (requested > currentMonth) throw new Error('Future months are not available');
}

async function extractPixel(url: string, latitude: number, longitude: number, signal: AbortSignal): Promise<number> {
  signal.throwIfAborted();
  const halfCell = GRID_RESOLUTION_DEGREES / 2;
  const args = [
    '-q',
    '--config', 'GDAL_HTTP_TIMEOUT', '20',
    '--config', 'GDAL_HTTP_MAX_RETRY', '2',
    '--config', 'GDAL_HTTP_RETRY_DELAY', '1',
    '-of', 'XYZ',
    '-b', '1',
    '-outsize', '1', '1',
    '-r', 'near',
    '-projwin',
    String(longitude - halfCell),
    String(latitude + halfCell),
    String(longitude + halfCell),
    String(latitude - halfCell),
    `/vsicurl/${url}`,
    '/vsistdout/',
  ];
  const binary = process.env.GDAL_TRANSLATE_BIN || 'gdal_translate';
  const result = await execFileAsync(binary, args, {
    timeout: 45000,
    signal,
    maxBuffer: 1024 * 1024,
    encoding: 'utf8',
    windowsHide: true,
  });
  signal.throwIfAborted();
  const stdout = typeof result.stdout === 'string' ? result.stdout : String(result.stdout);
  const stderr = typeof result.stderr === 'string' ? result.stderr : String(result.stderr);
  if (!stdout.trim()) {
    throw new Error(stderr.trim() || 'GDAL returned an empty raster sample');
  }
  return parseGdalXyzOutput(stdout);
}

export class ChirpsRainfallService {
  static async getMonthly(
    latitude: number,
    longitude: number,
    month: string,
  ): Promise<ChirpsMonthlyRainfall> {
    validateCoordinate(latitude, longitude);
    validateMonth(month);

    const rights = await assessSourceUseWithRegistry('chirps3', 'advisory_context', 'regional');
    if (!rights.allowed) {
      return {
        source: 'CHIRPS v3 monthly Africa',
        dataStatus: 'unavailable',
        period: month,
        rainfallMm: null,
        location: { latitude, longitude },
        resolution: '0.05 degrees (~5.5 km at the equator)',
        sourceUrl: chirpsMonthlyUrl(month),
        attribution: rights.attribution ?? '',
        interpretation: 'A gridded monthly rainfall estimate, not a local rain-gauge observation.',
        reason: rights.reason,
      };
    }

    const sourceUrl = chirpsMonthlyUrl(month);
    // Partition cached observations by the reviewed policy, not merely the product URL.
    const fingerprint = (policy: unknown) => createHash('sha256').update(JSON.stringify(policy)).digest('hex');
    const policyRevision = fingerprint(rights.policy);
    const cacheKey = JSON.stringify(['monthly-africa', month, latitude, longitude, policyRevision]);
    const assertCurrentRights = async () => {
      const current = await assessSourceUseWithRegistry('chirps3', 'advisory_context', 'regional');
      if (!current.allowed || fingerprint(current.policy) !== policyRevision) {
        throw new Error('CHIRPS source rights changed during retrieval');
      }
    };

    try {
      const sample = async (signal: AbortSignal) => {
        const value = await extractPixel(sourceUrl, latitude, longitude, signal);
        await assertCurrentRights();
        signal.throwIfAborted();
        return value;
      };
      // Advisory permission alone does not grant storage permission.
      const rainfallMm = rights.policy?.allowed.persistent_storage === true
        ? await rateLimitedFetch<number>('chirps', cacheKey, sample)
        : await rateLimitedUncachedFetch<number>('chirps', sample);
      // Also revalidate a cache hit before exposing it to the caller.
      await assertCurrentRights();
      return {
        source: 'CHIRPS v3 monthly Africa',
        dataStatus: 'regional_estimate',
        period: month,
        rainfallMm,
        location: { latitude, longitude },
        resolution: '0.05 degrees (~5.5 km at the equator)',
        sourceUrl,
        attribution: rights.attribution ?? '',
        interpretation: 'Estimated accumulated precipitation for the grid cell covering this coordinate. It is not a farm rain-gauge reading or a stand-alone basis for an input prescription.',
      };
    } catch {
      // Coordinates and transport errors may contain private location information.
      logger.warn('CHIRPS monthly raster sample unavailable', { month });
      return {
        source: 'CHIRPS v3 monthly Africa',
        dataStatus: 'unavailable',
        period: month,
        rainfallMm: null,
        location: { latitude, longitude },
        resolution: '0.05 degrees (~5.5 km at the equator)',
        sourceUrl,
        attribution: rights.attribution ?? '',
        interpretation: 'A gridded monthly rainfall estimate, not a local rain-gauge observation.',
        reason: 'The requested rainfall observation could not be retrieved or its current source permissions could not be confirmed.',
      };
    }
  }
}
