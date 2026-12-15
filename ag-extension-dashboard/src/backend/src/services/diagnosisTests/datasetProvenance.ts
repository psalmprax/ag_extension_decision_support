import { createHash } from 'crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { query, withTransaction } from '@/services/databaseService';
import { normaliseLabel } from './matching';

const uuid = z.string().uuid();
const reference = z.string().trim().min(10).max(2000);
export const datasetAssetSchema = z.object({
    sourceType: z.enum(['field_collected','public_dataset','partner_provided']),
    datasetKey: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,119}$/),
    split: z.enum(['train','validation','test']),
    sourcePolicyId: uuid.optional(),
    consentId: uuid.optional(),
    evidenceReference: reference,
    evaluationAllowed: z.boolean(),
    trainingAllowed: z.boolean(),
    externalProcessingAllowed: z.boolean(),
}).strict().superRefine((v,ctx) => {
    const field = v.sourceType === 'field_collected';
    if (field ? !v.consentId || !!v.sourcePolicyId : !v.sourcePolicyId || !!v.consentId) {
        ctx.addIssue({code:'custom',message:'Field assets need farmer consent; external assets need an exact reviewed source policy'});
    }
    if (v.split === 'train' ? !v.trainingAllowed : !v.evaluationAllowed) {
        ctx.addIssue({code:'custom',path:['split'],message:'The selected split must be permitted'});
    }
});
export const datasetReviewSchema = z.discriminatedUnion('decision',[
    z.object({decision:z.literal('approve'),confirmedLabel:z.string().trim().min(2).max(160),
        method:z.enum(['agronomist_reviewed','lab_confirmed']), reviewerQualification:reference, evidenceReference:reference}).strict(),
    z.object({decision:z.literal('reject'),evidenceReference:reference}).strict(),
]);
type AssetInput = z.infer<typeof datasetAssetSchema>;

export class DatasetAssetError extends Error {
    constructor(message: string, readonly status=400) { super(message); }
}
interface Photo {
    image_id:string; crop:string; label:string; labelled_by:string; sha256:string;
    farmer_id:string|null; tenant_id:string|null; storage_key:string;
}
interface AssetRow {
    id:string; image_id:string; source_type:AssetInput['sourceType']; dataset_key:string;
    split:AssetInput['split']; source_policy_id:string|null; consent_id:string|null;
    content_hash:string; crop:string; label:string; submitted_by:string|null; review_status:string;
    evaluation_allowed:boolean; training_allowed:boolean; external_processing_allowed:boolean;
    evidence_reference:string;
}

async function currentAdmin(client: PoolClient, principal: string) {
    const r=await client.query(
        `SELECT id FROM users WHERE id=$1 AND role='admin' AND is_system_admin IS TRUE
          AND is_active IS TRUE AND is_demo IS NOT TRUE FOR SHARE`,[principal]);
    if (r.rowCount!==1) throw new DatasetAssetError('System administrator privileges required',403);
}
async function lockPhoto(client:PoolClient,imageId:string):Promise<Photo> {
    const r=await client.query<Photo>(
        `SELECT t.id AS image_id,t.crop,t.label,t.labelled_by,u.sha256,u.farmer_id,u.tenant_id,u.storage_key
           FROM diagnosis_test_images t JOIN upload_records u ON u.id=t.upload_id
           JOIN users owner ON owner.id=u.owner_user_id
          WHERE t.id=$1 AND u.status='active' AND u.scan_status='clean'
            AND u.mime_type IN ('image/jpeg','image/png','image/webp')
            AND u.sha256 ~ '^[a-f0-9]{64}$' AND owner.is_active IS TRUE AND owner.is_demo IS NOT TRUE
          FOR UPDATE OF t,u`,[imageId]);
    if(!r.rows[0]) throw new DatasetAssetError('Active, clean labelled photo not found',404);
    return r.rows[0];
}

/** Recheck the current right, under the same row/registry locks used for writes. */
async function lockRights(client:PoolClient,photo:Photo,input:AssetInput):Promise<string> {
    if(input.sourceType==='field_collected') {
        if(!photo.farmer_id||!input.consentId) throw new DatasetAssetError('Field provenance requires a linked farmer and consent');
        const r=await client.query(
            `SELECT c.id FROM farmers f JOIN data_consents c ON c.farmer_id=f.id
              WHERE f.id=$1 AND c.id=$2 AND f.is_active IS TRUE AND f.is_demo IS NOT TRUE
                AND f.tenant_id IS NOT DISTINCT FROM $3::uuid
                AND c.tenant_id IS NOT DISTINCT FROM f.tenant_id AND c.recorded_by=f.user_id
                AND c.purpose='agricultural_ai_dataset_use' AND c.status='granted'
                AND c.metadata->'commercialUseAllowed'='true'::jsonb
                AND (NOT $4::boolean OR c.metadata->'evaluationAllowed'='true'::jsonb)
                AND (NOT $5::boolean OR c.metadata->'trainingAllowed'='true'::jsonb)
                AND (NOT $6::boolean OR c.metadata->'externalProcessingAllowed'='true'::jsonb)
              FOR SHARE OF f,c`,
            [photo.farmer_id,input.consentId,photo.tenant_id,input.evaluationAllowed,input.trainingAllowed,input.externalProcessingAllowed]);
        if(r.rowCount!==1) throw new DatasetAssetError('Current farmer-bound consent does not permit the proposed use',409);
        return 'field';
    }
    if(photo.farmer_id||!input.sourcePolicyId) throw new DatasetAssetError('External dataset assets must not contain a linked farmer');
    const source=await client.query<{source_id:string}>('SELECT source_id FROM data_source_policies WHERE id=$1',[input.sourcePolicyId]);
    if(!source.rows[0]) throw new DatasetAssetError('Source policy not found',409);
    const sourceId=source.rows[0].source_id;
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[sourceId]);
    const policy=await client.query(
        `SELECT p.id FROM data_source_policies p JOIN users reviewer ON reviewer.id=p.reviewed_by
          WHERE p.id=$1 AND p.status='active' AND p.rights_verified IS TRUE
            AND (p.expires_at IS NULL OR p.expires_at>clock_timestamp())
            AND p.permitted_uses ? 'commercial_service' AND p.permitted_uses ? 'persistent_storage'
            AND (NOT $2::boolean OR p.permitted_uses ? 'model_training')
            AND reviewer.is_system_admin IS TRUE AND reviewer.is_active IS TRUE AND reviewer.is_demo IS NOT TRUE
          FOR SHARE OF p`,[input.sourcePolicyId,input.trainingAllowed]);
    if(policy.rowCount!==1) throw new DatasetAssetError('Current source policy does not permit the proposed use',409);
    // Evaluation/processor permissions are separately reviewed asset evidence;
    // a generic commercial licence is not itself proof of processor terms.
    return sourceId;
}
function bindingKey(kind:string,identity:string):string {
    return createHash('sha256').update(JSON.stringify([kind,identity])).digest('hex');
}
async function bindSplit(client:PoolClient,photo:Photo,input:AssetInput,sourceId:string) {
    const keys = [bindingKey('content',photo.sha256),bindingKey('dataset',sourceId+':'+input.datasetKey)];
    if(photo.farmer_id) keys.push(bindingKey('farmer',photo.farmer_id));
    // A unique binding serializes competing cross-split claims. Sorted lock
    // order prevents a pair of overlapping submissions from deadlocking.
    for(const key of keys.toSorted()) {
        await client.query(
            'INSERT INTO diagnosis_dataset_split_bindings(binding_key,split) VALUES ($1,$2) ON CONFLICT DO NOTHING',
            [key,input.split]);
        const actual=await client.query<{split:string}>('SELECT split FROM diagnosis_dataset_split_bindings WHERE binding_key=$1',[key]);
        if(actual.rows[0]?.split!==input.split) throw new DatasetAssetError('Content, farmer or source dataset is already bound to another split',409);
    }
}

export async function submitDatasetAsset(principal:string,imageId:string,raw:unknown):Promise<{id:string;reviewStatus:string}> {
    if(!uuid.safeParse(imageId).success) throw new DatasetAssetError('Photo not found',404);
    const input=datasetAssetSchema.parse(raw);
    return withTransaction(async client=>{
        await currentAdmin(client,principal);
        const photo=await lockPhoto(client,imageId);
        const sourceId=await lockRights(client,photo,input);
        const current=await client.query("SELECT id FROM diagnosis_dataset_assets WHERE image_id=$1 AND review_status IN ('pending','approved')",[imageId]);
        if(current.rowCount) throw new DatasetAssetError('A current asset version already exists',409);
        await bindSplit(client,photo,input,sourceId);
        const inserted=await client.query<{id:string;review_status:string}>(
            `INSERT INTO diagnosis_dataset_assets(image_id,source_type,dataset_key,split,content_hash,crop,label,
                source_policy_id,consent_id,evidence_reference,evaluation_allowed,training_allowed,
                external_processing_allowed,submitted_by)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id,review_status`,
            [imageId,input.sourceType,input.datasetKey,input.split,photo.sha256,photo.crop,photo.label,
             input.sourcePolicyId??null,input.consentId??null,input.evidenceReference,input.evaluationAllowed,
             input.trainingAllowed,input.externalProcessingAllowed,principal]);
        if(!inserted.rows[0]) throw new Error('Dataset admission insert failed');
        return {id:inserted.rows[0].id,reviewStatus:inserted.rows[0].review_status};
    });
}

export async function reviewDatasetAsset(principal:string,assetId:string,raw:unknown):Promise<{id:string;reviewStatus:string}> {
    if(!uuid.safeParse(assetId).success) throw new DatasetAssetError('Dataset asset not found',404);
    const input=datasetReviewSchema.parse(raw);
    return withTransaction(async client=>{
        await currentAdmin(client,principal);
        // Lock the photo first, matching submission's lock order.
        const initial=await client.query<{image_id:string}>('SELECT image_id FROM diagnosis_dataset_assets WHERE id=$1',[assetId]);
        if(!initial.rows[0]) throw new DatasetAssetError('Dataset asset not found',404);
        const photo=await lockPhoto(client,initial.rows[0].image_id);
        const result=await client.query<AssetRow>('SELECT * FROM diagnosis_dataset_assets WHERE id=$1 FOR UPDATE',[assetId]);
        const asset=result.rows[0];
        if(!asset||asset.review_status!=='pending') throw new DatasetAssetError('Only pending versions can be reviewed',409);
        if(!asset.submitted_by||asset.submitted_by===principal||photo.labelled_by===principal) {
            throw new DatasetAssetError('Independent reviewer must differ from submitter and original labeller',403);
        }
        if(input.decision==='approve') {
            if(photo.sha256!==asset.content_hash||photo.crop!==asset.crop||photo.label!==asset.label||
               normaliseLabel(input.confirmedLabel)!==asset.label) throw new DatasetAssetError('Photo, hash or label changed; reject this version and resubmit',409);
            await lockRights(client,photo,{
                sourceType:asset.source_type,datasetKey:asset.dataset_key,split:asset.split,
                sourcePolicyId:asset.source_policy_id??undefined,consentId:asset.consent_id??undefined,
                evidenceReference:asset.evidence_reference,evaluationAllowed:asset.evaluation_allowed,
                trainingAllowed:asset.training_allowed,externalProcessingAllowed:asset.external_processing_allowed,
            });
        }
        const status=input.decision==='approve'?'approved':'rejected';
        const updated=await client.query<{id:string;review_status:string}>(
            `UPDATE diagnosis_dataset_assets SET review_status=$2,reviewed_by=$3,reviewed_at=NOW(),
                review_method=$4,review_evidence=$5,reviewer_qualification=$6
              WHERE id=$1 AND review_status='pending' RETURNING id,review_status`,
            [assetId,status,principal,input.decision==='approve'?input.method:null,input.evidenceReference,
             input.decision==='approve'?input.reviewerQualification:null]);
        if(!updated.rows[0]) throw new DatasetAssetError('Dataset version changed',409);
        return {id:updated.rows[0].id,reviewStatus:updated.rows[0].review_status};
    });
}

export const datasetRevocationSchema=z.object({reason:reference}).strict();

export async function revokeDatasetAsset(principal:string,assetId:string,raw:unknown):Promise<{id:string;reviewStatus:string}> {
    if(!uuid.safeParse(assetId).success) throw new DatasetAssetError('Dataset asset not found',404);
    const input=datasetRevocationSchema.parse(raw);
    return withTransaction(async client=>{
        await currentAdmin(client,principal);
        const changed=await client.query<{id:string;review_status:string}>(
            `UPDATE diagnosis_dataset_assets SET review_status='revoked',revoked_by=$2,
               revoked_at=NOW(),revocation_reason=$3
               WHERE id=$1 AND review_status IN ('pending','approved') RETURNING id,review_status`,
            [assetId,principal,input.reason]);
        if(!changed.rows[0]) throw new DatasetAssetError('Current dataset asset not found',404);
        return {id:changed.rows[0].id,reviewStatus:changed.rows[0].review_status};
    });
}

export async function datasetAssetSummary() {
    const {rows}=await query(
        `SELECT a.review_status,a.source_type,a.split,COUNT(*)::int AS assets,
            COUNT(e.asset_id)::int AS currently_eligible_for_evaluation
           FROM diagnosis_dataset_assets a LEFT JOIN diagnosis_eligible_evaluation_assets e ON e.asset_id=a.id
          GROUP BY a.review_status,a.source_type,a.split ORDER BY a.source_type,a.split,a.review_status`);
    return rows;
}

interface TrainingCandidate { asset_id:string; content_hash:string; crop:string; label:string; dataset_key:string }
/** A bounded, current metadata-only selection, never an export of media or an authorization to train. */
export async function trainingCandidateManifest(principal:string) {
    if(process.env.DIAGNOSIS_TRAINING_MANIFEST_VERIFIED!=='true') {
        throw new DatasetAssetError('Training manifest is not available until the training and retention review is complete',503);
    }
    return withTransaction(async client=>{
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await currentAdmin(client,principal);
        const {rows}=await client.query<TrainingCandidate>(
            `SELECT DISTINCT ON (content_hash) asset_id,content_hash,crop,label,dataset_key
               FROM diagnosis_eligible_training_assets
              ORDER BY content_hash,asset_id LIMIT 401`);
        if(rows.length>400) throw new DatasetAssetError('Training candidate set exceeds the bounded manifest size; no partial manifest returned',409);
        const manifestHash=createHash('sha256').update(JSON.stringify(rows.map(row=>
            [row.asset_id,row.content_hash,row.crop,row.label,row.dataset_key]))).digest('hex');
        return {manifestHash,generatedAt:new Date().toISOString(),count:rows.length,
            metadataOnly:true,trainingExecutionAuthorized:false,assets:rows};
    });
}
