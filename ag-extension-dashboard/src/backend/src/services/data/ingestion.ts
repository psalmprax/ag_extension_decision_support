import { createHash } from 'crypto';
import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { NasaPowerService } from '@/services/nasaPowerService';
import { SoilGridsService } from '@/services/soilGridsService';
import { canIngestForCommercialService } from './sourcePolicy';

interface DataSourceRow {
  source_key: string; provider: string; name: string;
  license_name: string | null; license_url: string | null; attribution_text: string | null;
  commercial_use_allowed: boolean | null; model_training_allowed: boolean | null;
  redistribution_allowed: boolean | null; license_review_status: string; enabled: boolean;
}
export interface PointIngestionInput {
  sourceKey: 'nasa-power' | 'soilgrids'; latitude: number; longitude: number;
  country?: string; region?: string; crop?: string; startDate?: string; endDate?: string; requestedBy: string;
}
export interface PointIngestionResult {
  runId: string; sourceKey: string; recordsReceived: number; recordsStored: number; dataKind: string;
}
function makeRecordKey(sourceKey: string, kind: string, lat: number, lng: number, period: string): string {
  return createHash('sha256').update([sourceKey, kind, lat.toFixed(5), lng.toFixed(5), period].join('|')).digest('hex');
}

/** Stores source observations with licence snapshots. Records are not auto-grounded or auto-trained on. */
export async function ingestPointData(input: PointIngestionInput): Promise<PointIngestionResult> {
  const sources = await query<DataSourceRow>(
    \`SELECT source_key, provider, name, license_name, license_url, attribution_text,
            commercial_use_allowed, model_training_allowed, redistribution_allowed,
            license_review_status, enabled FROM data_source_registry WHERE source_key = $1\`,
    [input.sourceKey],
  );
  const source = sources.rows[0];
  if (!source) throw new Error('Data source is not registered');
  if (!canIngestForCommercialService({
    enabled: source.enabled, licenseReviewStatus: source.license_review_status,
    commercialUseAllowed: source.commercial_use_allowed, modelTrainingAllowed: source.model_training_allowed,
    redistributionAllowed: source.redistribution_allowed,
  })) throw new Error('Data source is not cleared for commercial ingestion');

  const request = {
    latitude: input.latitude, longitude: input.longitude, country: input.country ?? null,
    region: input.region ?? null, crop: input.crop ?? null,
    startDate: input.startDate ?? null, endDate: input.endDate ?? null,
  };
  const created = await query<{ id: string }>(
    \`INSERT INTO data_ingestion_runs (source_key, requested_by, status, request_metadata)
     VALUES ($1, $2, 'running', $3::jsonb) RETURNING id\`,
    [input.sourceKey, input.requestedBy, JSON.stringify(request)],
  );
  const runId = created.rows[0].id;
  let received = 0;
  let stored = 0;
  let dataKind = '';
  try {
    const licenceSnapshot = JSON.stringify({
      provider: source.provider, sourceName: source.name, licenseName: source.license_name,
      licenseUrl: source.license_url, attribution: source.attribution_text,
      commercialUseAllowed: source.commercial_use_allowed, modelTrainingAllowed: source.model_training_allowed,
      redistributionAllowed: source.redistribution_allowed, reviewStatus: source.license_review_status,
    });
    if (input.sourceKey === 'nasa-power') {
      if (!input.startDate || !input.endDate) throw new Error('NASA POWER ingestion requires startDate and endDate');
      if (input.startDate > input.endDate) throw new Error('startDate must not be after endDate');
      dataKind = 'daily_agroclimate';
      const observations = await NasaPowerService.getDaily(input.latitude, input.longitude, input.startDate, input.endDate);
      if (observations.length === 0) throw new Error('NASA POWER returned no valid observations');
      received = observations.length;
      for (const point of observations) {
        const key = makeRecordKey(input.sourceKey, dataKind, input.latitude, input.longitude, point.date);
        const result = await query(
          \`INSERT INTO agricultural_data_records
             (record_key, source_key, ingestion_run_id, data_kind, country, region, crop,
              latitude, longitude, observed_at, period_start, period_end, data_status, payload, license_snapshot, grounding_allowed)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$10::date,$10::date,'modelled',$11::jsonb,$12::jsonb,FALSE)
           ON CONFLICT (record_key) DO UPDATE SET ingestion_run_id=EXCLUDED.ingestion_run_id,
             payload=EXCLUDED.payload, license_snapshot=EXCLUDED.license_snapshot, ingested_at=NOW()\`,
          [key, input.sourceKey, runId, dataKind, input.country ?? null, input.region ?? null,
           input.crop ?? null, input.latitude, input.longitude, point.date, JSON.stringify(point), licenceSnapshot],
        );
        stored += result.rowCount;
      }
    } else {
      dataKind = 'soil_baseline_250m';
      const baseline = await SoilGridsService.fetchBaseline(input.latitude, input.longitude);
      if (!baseline || !baseline.raw) throw new Error('SoilGrids returned no usable baseline');
      received = 1;
      const key = makeRecordKey(input.sourceKey, dataKind, input.latitude, input.longitude, baseline.depth);
      const result = await query(
        \`INSERT INTO agricultural_data_records
           (record_key, source_key, ingestion_run_id, data_kind, country, region, crop,
            latitude, longitude, data_status, payload, license_snapshot, grounding_allowed)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'modelled',$10::jsonb,$11::jsonb,FALSE)
         ON CONFLICT (record_key) DO UPDATE SET ingestion_run_id=EXCLUDED.ingestion_run_id,
           payload=EXCLUDED.payload, license_snapshot=EXCLUDED.license_snapshot, ingested_at=NOW()\`,
        [key, input.sourceKey, runId, dataKind, input.country ?? null, input.region ?? null,
         input.crop ?? null, input.latitude, input.longitude, JSON.stringify(baseline), licenceSnapshot],
      );
      stored = result.rowCount;
    }
    await query(
      \`UPDATE data_ingestion_runs SET status='completed', records_received=$2, records_stored=$3, finished_at=NOW() WHERE id=$1\`,
      [runId, received, stored],
    );
    return { runId, sourceKey: input.sourceKey, recordsReceived: received, recordsStored: stored, dataKind };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown ingestion failure';
    await query(
      \`UPDATE data_ingestion_runs SET status='failed', records_received=$2, records_stored=$3,
              records_rejected=GREATEST($2-$3,0), error_summary=$4, finished_at=NOW() WHERE id=$1\`,
      [runId, received, stored, message.slice(0, 1000)],
    );
    logger.error('Agricultural data ingestion failed', { runId, sourceKey: input.sourceKey, message });
    throw error;
  }
}
