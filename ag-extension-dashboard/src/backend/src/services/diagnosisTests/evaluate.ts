/** Governed photo evaluation. Legacy labels and metrics are not admission evidence. */
import { createHash } from 'crypto';
import { z } from 'zod';
import { query, withTransaction } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { readStoredUpload } from '@/services/uploadService';
import { plantDiseaseService } from '@/services/plantDiseaseService';
import { matchesLabel, topPrediction } from './matching';
import { modelIdentity } from './gate';
import { TestSetError } from './testSet';

const configuredLimit = Number(process.env.DIAGNOSIS_TEST_MAX_PHOTOS || 400);
export const MAX_PHOTOS_PER_RUN = Number.isSafeInteger(configuredLimit) && configuredLimit > 0
    ? Math.min(configuredLimit, 400) : 400;
interface ManifestPhoto { asset_id: string; ordinal: number; content_hash: string; crop: string; label: string }
interface RunManifest extends ManifestPhoto { total: number; manifest_hash: string }
interface LivePhoto { image_id: string; storage_key: string }

export function manifestDigest(photos: readonly ManifestPhoto[]): string {
    return createHash('sha256').update(JSON.stringify(photos.map(p =>
        [p.ordinal,p.asset_id,p.content_hash,p.crop,p.label]))).digest('hex');
}
function requireProcessorVerification(): void {
    // All configured vision routes (including fallbacks) must be covered by
    // operator-verified processing terms. Never infer this from a public licence.
    if (process.env.DIAGNOSIS_EXTERNAL_EVALUATION_VERIFIED !== 'true') {
        throw new TestSetError('External evaluation is not available until processor verification is complete',503);
    }
}
async function livePhoto(runId:string,photo:ManifestPhoto):Promise<LivePhoto> {
    const {rows}=await query<LivePhoto>(
        `SELECT e.image_id,e.storage_key
           FROM diagnosis_eval_manifest m JOIN diagnosis_eval_runs r ON r.id=m.run_id
           JOIN diagnosis_eligible_evaluation_assets e ON e.asset_id=m.asset_id
             AND e.content_hash=m.content_hash AND e.crop=m.crop AND e.label=m.label
           JOIN users starter ON starter.id=r.started_by
          WHERE m.run_id=$1 AND m.asset_id=$2 AND m.content_hash=$3 AND m.crop=$4 AND m.label=$5
            AND r.status='running' AND r.manifest_hash IS NOT NULL
            AND starter.role='admin' AND starter.is_system_admin IS TRUE
            AND starter.is_active IS TRUE AND starter.is_demo IS NOT TRUE`,
        [runId,photo.asset_id,photo.content_hash,photo.crop,photo.label]);
    if(!rows[0]) throw new TestSetError('Frozen evaluation asset is no longer eligible',409);
    return rows[0];
}

export interface PhotoResult { imageId:string; predicted:string; confidence:number|null; correct:boolean; model:string|null }
export async function testPhoto(runId:string,photo:ManifestPhoto):Promise<PhotoResult> {
    requireProcessorVerification();
    const current=await livePhoto(runId,photo);
    const buffer=await readStoredUpload(current.storage_key);
    if(createHash('sha256').update(buffer).digest('hex')!==photo.content_hash) {
        throw new TestSetError('Evaluation photo content integrity mismatch',409);
    }
    // A withdrawn consent or changed asset must block the next dispatch.
    // Already dispatched remote requests cannot be recalled by this check.
    requireProcessorVerification();
    const beforeDispatch=await livePhoto(runId,photo);
    if(beforeDispatch.image_id!==current.image_id||beforeDispatch.storage_key!==current.storage_key) {
        throw new TestSetError('Evaluation asset changed before dispatch',409);
    }
    const analysis=await plantDiseaseService.analyzeImage(buffer,photo.crop);
    const top=topPrediction(analysis);
    const model=modelIdentity(analysis.provenance);
    return {imageId:current.image_id,predicted:top.name.slice(0,200),confidence:top.confidence,
        correct:analysis.overallHealth!=='unknown'&&matchesLabel(top.name,photo.label),
        model:isNamedModel(model)?model:null};
}
export const isNamedModel=(model:string|null):model is string=>
    Boolean(model?.includes('/')&&!model.startsWith('unknown provider/'));

export function measuredModel(models:ReadonlyArray<string|null>):string|null {
    if(models.length===0) return null;
    const answered=new Set(models);
    if(answered.has(null)) return 'unnamed model';
    if(answered.size>1) return 'more than one model';
    return models[0];
}

async function loadSealedManifest(runId:string):Promise<ManifestPhoto[]> {
    const {rows}=await query<RunManifest>(
        `SELECT m.asset_id,m.ordinal,m.content_hash,m.crop,m.label,r.total,r.manifest_hash
           FROM diagnosis_eval_manifest m JOIN diagnosis_eval_runs r ON r.id=m.run_id
          WHERE r.id=$1 AND r.status='running' AND r.manifest_hash IS NOT NULL
          ORDER BY m.ordinal`,[runId]);
    if(!rows.length||rows.length!==Number(rows[0].total)||manifestDigest(rows)!==rows[0].manifest_hash) {
        throw new TestSetError('Evaluation manifest is incomplete or changed',409);
    }
    return rows;
}
async function recordResult(runId:string,result:PhotoResult):Promise<void> {
    await withTransaction(async client=>{
        // DB trigger also rechecks manifest eligibility and run state.
        const inserted=await client.query(
            `INSERT INTO diagnosis_eval_results(run_id,image_id,predicted,confidence,correct,actual_model)
             VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
            [runId,result.imageId,result.predicted,result.confidence,result.correct,result.model]);
        if(inserted.rowCount!==1) throw new Error('Evaluation result already recorded or unavailable');
        const updated=await client.query(
            "UPDATE diagnosis_eval_runs SET done=done+1,correct=correct+$2 WHERE id=$1 AND status='running'",
            [runId,result.correct?1:0]);
        if(updated.rowCount!==1) throw new Error('Evaluation run no longer active');
    });
}
export async function runEvaluation(runId:string):Promise<void> {
    try {
        requireProcessorVerification();
        const photos=await loadSealedManifest(runId);
        const models:Array<string|null>=[];
        for(const photo of photos) {
            const result=await testPhoto(runId,photo);
            await recordResult(runId,result);
            models.push(result.model);
        }
        // Never overwrite another model's evidence. Mixed runs record actual
        // per-photo identities but cannot qualify in the governed status view.
        await query(
            "UPDATE diagnosis_eval_runs SET status='finished',finished_at=NOW(),model=$2 WHERE id=$1 AND status='running' AND done=total",
            [runId,measuredModel(models)]);
    } catch(error) {
        logger.error(`Diagnosis test run ${runId} failed:`,error);
        await query("UPDATE diagnosis_eval_runs SET status='failed',finished_at=NOW() WHERE id=$1 AND status='running'",[runId]);
    }
}

/** Seal an immutable, deduplicated test cohort before any provider request. */
export async function startEvaluation(startedBy:string):Promise<{id:string;total:number}> {
    requireProcessorVerification();
    const run=await withTransaction(async client=>{
        const user=await client.query(
            "SELECT id FROM users WHERE id=$1 AND role='admin' AND is_system_admin IS TRUE AND is_active IS TRUE AND is_demo IS NOT TRUE FOR SHARE",
            [startedBy]);
        if(user.rowCount!==1) throw new TestSetError('System administrator privileges required',403);
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('diagnosis-governed-evaluation',0))");
        await client.query("UPDATE diagnosis_eval_runs SET status='failed',finished_at=NOW() WHERE status='running' AND started_at <= NOW()-INTERVAL '6 hours'");
        const running=await client.query("SELECT 1 FROM diagnosis_eval_runs WHERE status='running' LIMIT 1");
        if(running.rows.length) throw new TestSetError('A test run is already going. Wait for it to finish.',409);
        const {rows}=await client.query<Omit<ManifestPhoto,'ordinal'>>(
            `SELECT DISTINCT ON (content_hash) asset_id,content_hash,crop,label
               FROM diagnosis_eligible_evaluation_assets
              ORDER BY content_hash,asset_id LIMIT $1`,[MAX_PHOTOS_PER_RUN]);
        if(!rows.length) throw new TestSetError('No currently rights-cleared independently reviewed test photos are available',409);
        const photos=rows.map((row,ordinal)=>({...row,ordinal}));
        const inserted=await client.query<{id:string}>(
            'INSERT INTO diagnosis_eval_runs(started_by,total) VALUES ($1,$2) RETURNING id',[startedBy,photos.length]);
        const id=inserted.rows[0]?.id;
        if(!id) throw new Error('Could not allocate evaluation run');
        const entries=await client.query(
            `INSERT INTO diagnosis_eval_manifest(run_id,asset_id,ordinal,content_hash,crop,label)
             SELECT $1,asset_id,ordinal,content_hash,crop,label
               FROM jsonb_to_recordset($2::jsonb) AS p(asset_id uuid,ordinal int,content_hash text,crop text,label text)`,
            [id,JSON.stringify(photos)]);
        if(entries.rowCount!==photos.length) throw new Error('Incomplete manifest insertion');
        const sealed=await client.query(
            'UPDATE diagnosis_eval_runs SET manifest_hash=$2 WHERE id=$1 AND manifest_hash IS NULL',
            [id,manifestDigest(photos)]);
        if(sealed.rowCount!==1) throw new Error('Could not seal evaluation manifest');
        return {id,total:photos.length};
    });
    setImmediate(()=>{void runEvaluation(run.id).catch(error=>logger.error('Evaluation finalization failed:',error));});
    return run;
}

export interface RunSummary {
    id: string; status: string; total: number; done: number; correct: number;
    startedAt: string; finishedAt: string | null;
}

export async function latestRuns(limit = 5): Promise<RunSummary[]> {
    const { rows } = await query<{ id: string; status: string; total: number; done: number; correct: number; started_at: Date; finished_at: Date | null }>(
        `SELECT id, status, total, done, correct, started_at, finished_at FROM diagnosis_eval_runs ORDER BY started_at DESC LIMIT $1`,
        [limit],
    );
    return rows.map(row => ({
        id: row.id, status: row.status, total: row.total, done: row.done, correct: row.correct,
        startedAt: new Date(row.started_at).toISOString(), finishedAt: row.finished_at ? new Date(row.finished_at).toISOString() : null,
    }));
}

/** The photos a run got wrong, to show the team where it fails. */
export async function runMistakes(runId: string, limit = 100) {
    const { rows } = await query<{ image_id: string; crop: string; label: string; predicted: string | null; storage_key: string }>(
        `SELECT r.image_id, m.crop, m.label, r.predicted, e.storage_key
           FROM diagnosis_eval_results r
           JOIN diagnosis_eval_manifest m ON m.run_id=r.run_id
           JOIN diagnosis_eligible_evaluation_assets e ON e.asset_id=m.asset_id AND e.image_id=r.image_id
             AND e.content_hash=m.content_hash AND e.crop=m.crop AND e.label=m.label
          WHERE r.run_id=$1 AND NOT r.correct
          ORDER BY m.crop,m.label,m.ordinal LIMIT $2`,
        [runId, limit],
    );
    return rows.map(row => ({
        imageId: row.image_id, crop: row.crop, label: row.label, predicted: row.predicted,
        url: `/api/v1/upload/file/${encodeURIComponent(row.storage_key)}`,
    }));
}

/** Historical run identity with current validity; no image URLs or private farm identifiers. */
export async function governedRunReport(runId:string) {
    if(!z.string().uuid().safeParse(runId).success) throw new TestSetError('Evaluation run not found',404);
    return withTransaction(async client=>{
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const run=await client.query(
            `SELECT r.id,r.status,r.total,r.done,r.correct,r.model,r.manifest_hash,r.started_at,r.finished_at,
                EXISTS (SELECT 1 FROM diagnosis_valid_governed_runs v WHERE v.id=r.id) AS currently_valid
               FROM diagnosis_eval_runs r WHERE r.id=$1`,[runId]);
        if(!run.rows[0]) throw new TestSetError('Evaluation run not found',404);
        const classes=await client.query(
            `SELECT crop,label,samples,correct,distinct_farmers,correct_farms
               FROM diagnosis_governed_class_status WHERE run_id=$1 ORDER BY crop,label`,[runId]);
        return {run:run.rows[0],classes:classes.rows,
            evidenceScope:'Frozen reviewed dataset only; not a field-impact or deployment-wide accuracy claim'};
    });
}
