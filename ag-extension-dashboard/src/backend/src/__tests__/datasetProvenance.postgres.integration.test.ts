import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client, Pool, type PoolClient } from 'pg';
import { query, withTransaction } from '@/services/databaseService';
import { submitDatasetAsset, reviewDatasetAsset, revokeDatasetAsset, datasetAssetSchema, trainingCandidateManifest } from '@/services/diagnosisTests/datasetProvenance';

jest.mock('@/services/databaseService', () => ({ query:jest.fn(),withTransaction:jest.fn() }));

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const submitter=id(1),reviewer=id(2),farmerUser=id(3),labeller=id(4),tenantAdmin=id(5),farmer=id(6),tenant=id(7),consent=id(8);
const input={sourceType:'field_collected',datasetKey:'field-study',split:'test',consentId:consent,
    evidenceReference:'fixture: signed farmer permission',evaluationAllowed:true,trainingAllowed:true,externalProcessingAllowed:true};
const approval={decision:'approve',confirmedLabel:'rust',method:'agronomist_reviewed',
    reviewerQualification:'fixture: independent agronomist',evidenceReference:'fixture: signed label review'};

it('rejects field assets without a consent record or incompatible split rights',()=>{
    expect(datasetAssetSchema.safeParse({...input,consentId:undefined}).success).toBe(false);
    expect(datasetAssetSchema.safeParse({...input,split:'train',trainingAllowed:false}).success).toBe(false);
});

const url=process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const schema=`dataset_admission_test_${process.pid}`;
(url?describe:describe.skip)('dataset admission on PostgreSQL',()=>{
    let admin:Client;
    let pool:Pool;
    beforeAll(async()=>{
        admin=new Client({connectionString:url});await admin.connect();await admin.query(`CREATE SCHEMA ${schema}`);
        pool=new Pool({connectionString:url,options:`-c search_path=${schema},public`,max:4});
        await pool.query(`
            CREATE TABLE users(id uuid PRIMARY KEY,role text,is_system_admin boolean,is_active boolean,is_demo boolean);
            CREATE TABLE farmers(id uuid PRIMARY KEY,tenant_id uuid,user_id uuid,is_active boolean,is_demo boolean);
            CREATE TABLE data_consents(id uuid PRIMARY KEY,farmer_id uuid,tenant_id uuid,recorded_by uuid,purpose text,status text,metadata jsonb);
            CREATE TABLE upload_records(id uuid PRIMARY KEY,owner_user_id uuid,farmer_id uuid,tenant_id uuid,storage_key text,
                mime_type text,sha256 char(64),status text,scan_status text);
            CREATE TABLE diagnosis_test_images(id uuid PRIMARY KEY,upload_id uuid REFERENCES upload_records(id) ON DELETE CASCADE,
                crop varchar(80),label varchar(160),labelled_by uuid);
            CREATE FUNCTION prevent_decision_event_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'fixture append-only'; END; $$;
        `);
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20261125090000_diagnosis_testing/migration.sql'),'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20261212120000_data_source_policy_registry/migration.sql'),'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20261226100000_diagnosis_dataset_provenance/migration.sql'),'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20261227100000_governed_diagnosis_evaluation/migration.sql'),'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20261229100000_training_candidate_metadata/migration.sql'),'utf8'));
        await pool.query("INSERT INTO users VALUES ($1,'admin',true,true,false),($2,'admin',true,true,false),($3,'farmer',false,true,false),($4,'extension_officer',false,true,false),($5,'admin',false,true,false)",
            [submitter,reviewer,farmerUser,labeller,tenantAdmin]);
        await pool.query('INSERT INTO farmers VALUES ($1,$2,$3,true,false)',[farmer,tenant,farmerUser]);
        await pool.query("INSERT INTO data_consents VALUES ($1,$2,$3,$4,'agricultural_ai_dataset_use','granted',$5::jsonb)",
            [consent,farmer,tenant,farmerUser,JSON.stringify({commercialUseAllowed:true,evaluationAllowed:true,trainingAllowed:true,externalProcessingAllowed:true})]);
        for(let n=10;n<14;n++){
            await pool.query("INSERT INTO upload_records VALUES ($1,$2,$3,$4,$5,'image/png',$6,'active','clean')",
                [id(n),labeller,farmer,tenant,`photo-${n}.png`,String(n).padStart(64,'a')]);
            await pool.query("INSERT INTO diagnosis_test_images VALUES ($1,$2,'maize','rust',$3)",[id(n+20),id(n),labeller]);
        }
        jest.mocked(query).mockImplementation((async(sql:string,params?:unknown[])=>{
            const r=await pool.query(sql,params);return {rows:r.rows,rowCount:r.rowCount??0};
        }) as typeof query);
        jest.mocked(withTransaction).mockImplementation(async<T>(run:(c:PoolClient)=>Promise<T>)=>{
            const c=await pool.connect();try{await c.query('BEGIN');const result=await run(c);await c.query('COMMIT');return result;}
            catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
        });
    });
    afterAll(async()=>{
        if(pool)await pool.end();
        if(admin){await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await admin.end();}
    });
    it('requires system authority, independent review and continuously valid consent',async()=>{
        await expect(submitDatasetAsset(tenantAdmin,id(30),input)).rejects.toMatchObject({status:403});
        const asset=await submitDatasetAsset(submitter,id(30),input);
        expect(asset.reviewStatus).toBe('pending');
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM diagnosis_eligible_evaluation_assets')).rows[0].n).toBe(0);
        await expect(reviewDatasetAsset(submitter,asset.id,approval)).rejects.toMatchObject({status:403});
        await expect(reviewDatasetAsset(reviewer,asset.id,approval)).resolves.toMatchObject({reviewStatus:'approved'});
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM diagnosis_eligible_evaluation_assets')).rows[0].n).toBe(1);
        await expect(pool.query("UPDATE diagnosis_dataset_assets SET content_hash=$1 WHERE id=$2",['f'.repeat(64),asset.id])).rejects.toMatchObject({code:'55000'});
        await pool.query("UPDATE data_consents SET status='withdrawn' WHERE id=$1",[consent]);
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM diagnosis_eligible_evaluation_assets')).rows[0].n).toBe(0);
        await expect(submitDatasetAsset(submitter,id(31),input)).rejects.toMatchObject({status:409});
        expect((await pool.query("SELECT review_status FROM diagnosis_dataset_assets WHERE id=$1",[asset.id])).rows[0].review_status).toBe('revoked');
        // Fixture restores consent only for subsequent tests. Old evidence must stay revoked.
        await pool.query("UPDATE data_consents SET status='granted' WHERE id=$1",[consent]);
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM diagnosis_eligible_evaluation_assets')).rows[0].n).toBe(0);
    });
    it('refuses another split for the same farmer even if dataset and bytes differ',async()=>{
        await expect(submitDatasetAsset(submitter,id(31),{...input,datasetKey:'different',split:'train'})).rejects.toMatchObject({status:409});
        await expect(submitDatasetAsset(submitter,id(32),{...input,datasetKey:'different',split:'test'})).resolves.toMatchObject({reviewStatus:'pending'});
    });
    it('seals complete per-model evidence, counts a farm once and invalidates on consent withdrawal',async()=>{
        const first=await submitDatasetAsset(submitter,id(30),input);
        await reviewDatasetAsset(reviewer,first.id,approval);
        const pending=await pool.query("SELECT id FROM diagnosis_dataset_assets WHERE image_id=$1 AND review_status='pending'",[id(32)]);
        await reviewDatasetAsset(reviewer,pending.rows[0].id,approval);
        const run=id(90);
        const model='fixture/model-v1';
        await pool.query("INSERT INTO diagnosis_eval_runs(id,started_by,total) VALUES ($1,$2,2)",[run,submitter]);
        const assets=await pool.query("SELECT asset_id,image_id,content_hash,crop,label FROM diagnosis_eligible_evaluation_assets ORDER BY image_id");
        expect(assets.rows).toHaveLength(2);
        for(let i=0;i<assets.rows.length;i++){
            const item=assets.rows[i];
            await pool.query("INSERT INTO diagnosis_eval_manifest(run_id,asset_id,ordinal,content_hash,crop,label) VALUES ($1,$2,$3,$4,$5,$6)",
                [run,item.asset_id,i,item.content_hash,item.crop,item.label]);
        }
        await pool.query("UPDATE diagnosis_eval_runs SET manifest_hash=$2 WHERE id=$1",[run,'a'.repeat(64)]);
        await expect(pool.query("UPDATE diagnosis_eval_manifest SET label='changed' WHERE run_id=$1",[run])).rejects.toMatchObject({code:'55000'});
        for(let i=0;i<assets.rows.length;i++){
            await pool.query("INSERT INTO diagnosis_eval_results(run_id,image_id,predicted,correct,actual_model) VALUES ($1,$2,'rust',$3,$4)",
                [run,assets.rows[i].image_id,i===0,model]);
        }
        await pool.query("UPDATE diagnosis_eval_runs SET status='finished',done=2,correct=1,model=$2,finished_at=NOW() WHERE id=$1",[run,model]);
        expect((await pool.query('SELECT model,samples,correct,distinct_farmers,correct_farms FROM diagnosis_governed_class_status WHERE run_id=$1',[run])).rows)
            .toEqual([{model,samples:2,correct:1,distinct_farmers:1,correct_farms:0}]);
        await expect(pool.query("UPDATE diagnosis_eval_results SET correct=true WHERE run_id=$1",[run])).rejects.toMatchObject({code:'55000'});
        // A mixed-model run is retained but never certifies either model.
        const mixed=id(91);
        await pool.query("INSERT INTO diagnosis_eval_runs(id,started_by,total) VALUES ($1,$2,2)",[mixed,submitter]);
        await pool.query("INSERT INTO diagnosis_eval_manifest SELECT $1,asset_id,ordinal,content_hash,crop,label FROM diagnosis_eval_manifest WHERE run_id=$2",[mixed,run]);
        await pool.query("UPDATE diagnosis_eval_runs SET manifest_hash=$2 WHERE id=$1",[mixed,'b'.repeat(64)]);
        for(let i=0;i<assets.rows.length;i++){
            await pool.query("INSERT INTO diagnosis_eval_results(run_id,image_id,predicted,correct,actual_model) VALUES ($1,$2,'rust',true,$3)",
                [mixed,assets.rows[i].image_id,i===0?model:'fixture/other-model']);
        }
        // Even a misleading aggregate model cannot override actual identities.
        await pool.query("UPDATE diagnosis_eval_runs SET status='finished',done=2,correct=2,model=$2,finished_at=NOW() WHERE id=$1",[mixed,model]);
        expect((await pool.query('SELECT id FROM diagnosis_valid_governed_runs WHERE id=$1',[mixed])).rows).toEqual([]);
        await pool.query("UPDATE data_consents SET status='withdrawn' WHERE id=$1",[consent]);
        expect((await pool.query('SELECT id FROM diagnosis_valid_governed_runs WHERE id=$1',[run])).rows).toEqual([]);
        await pool.query("UPDATE data_consents SET status='granted' WHERE id=$1",[consent]);
        expect((await pool.query('SELECT id FROM diagnosis_valid_governed_runs WHERE id=$1',[run])).rows).toEqual([]);
    });
    it('requires fresh review after source changes and permits explicit irreversible revocation',async()=>{
        const first=await submitDatasetAsset(submitter,id(30),input);
        await reviewDatasetAsset(reviewer,first.id,approval);
        await pool.query("UPDATE diagnosis_test_images SET label='other' WHERE id=$1",[id(30)]);
        await pool.query("UPDATE diagnosis_test_images SET label='rust' WHERE id=$1",[id(30)]);
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM diagnosis_eligible_evaluation_assets')).rows[0].n).toBe(0);
        const second=await submitDatasetAsset(submitter,id(30),input);
        await reviewDatasetAsset(reviewer,second.id,approval);
        await pool.query("UPDATE upload_records SET scan_status='scan_failed' WHERE id=$1",[id(10)]);
        await pool.query("UPDATE upload_records SET scan_status='clean' WHERE id=$1",[id(10)]);
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM diagnosis_eligible_evaluation_assets')).rows[0].n).toBe(0);
        const third=await submitDatasetAsset(submitter,id(30),input);
        await reviewDatasetAsset(reviewer,third.id,approval);
        await expect(revokeDatasetAsset(tenantAdmin,third.id,{reason:'fixture: reviewer withdrew permission'})).rejects.toMatchObject({status:403});
        await expect(revokeDatasetAsset(reviewer,third.id,{reason:'fixture: reviewer withdrew permission'})).resolves.toMatchObject({reviewStatus:'revoked'});
        expect((await pool.query('SELECT review_evidence,revocation_reason FROM diagnosis_dataset_assets WHERE id=$1',[third.id])).rows[0])
            .toEqual({review_evidence:approval.evidenceReference,revocation_reason:'fixture: reviewer withdrew permission'});
        await expect(pool.query("UPDATE diagnosis_dataset_assets SET review_status='approved' WHERE id=$1",[third.id])).rejects.toMatchObject({code:'55000'});
    });
    it('serializes competing cross-split claims for the same farmer',async()=>{
        const otherUser=id(51),otherFarmer=id(52),otherConsent=id(53);
        await pool.query("INSERT INTO users VALUES ($1,'farmer',false,true,false)",[otherUser]);
        await pool.query("INSERT INTO farmers VALUES ($1,$2,$3,true,false)",[otherFarmer,tenant,otherUser]);
        await pool.query("INSERT INTO data_consents VALUES ($1,$2,$3,$4,'agricultural_ai_dataset_use','granted',$5::jsonb)",
            [otherConsent,otherFarmer,tenant,otherUser,JSON.stringify({commercialUseAllowed:true,evaluationAllowed:true,trainingAllowed:true,externalProcessingAllowed:true})]);
        for(let n=54;n<56;n++){
            await pool.query("INSERT INTO upload_records VALUES ($1,$2,$3,$4,$5,'image/png',$6,'active','clean')",
                [id(n),labeller,otherFarmer,tenant,`photo-${n}.png`,String(n).padStart(64,'a')]);
            await pool.query("INSERT INTO diagnosis_test_images VALUES ($1,$2,'maize','rust',$3)",[id(n+20),id(n),labeller]);
        }
        const outcomes=await Promise.allSettled([
            submitDatasetAsset(submitter,id(74),{...input,consentId:otherConsent,datasetKey:'parallel-a',split:'test'}),
            submitDatasetAsset(submitter,id(75),{...input,consentId:otherConsent,datasetKey:'parallel-b',split:'train'}),
        ]);
        expect(outcomes.filter(result=>result.status==='fulfilled')).toHaveLength(1);
        expect(outcomes.find(result=>result.status==='rejected')).toMatchObject({reason:{status:409}});
    });
    it('never includes test-split or withdrawn training photos in a metadata-only manifest',async()=>{
        const otherUser=id(61),otherFarmer=id(62),otherConsent=id(63),upload=id(64),image=id(65);
        await pool.query("INSERT INTO users VALUES ($1,'farmer',false,true,false)",[otherUser]);
        await pool.query("INSERT INTO farmers VALUES ($1,$2,$3,true,false)",[otherFarmer,tenant,otherUser]);
        await pool.query("INSERT INTO data_consents VALUES ($1,$2,$3,$4,'agricultural_ai_dataset_use','granted',$5::jsonb)",
            [otherConsent,otherFarmer,tenant,otherUser,JSON.stringify({commercialUseAllowed:true,trainingAllowed:true,evaluationAllowed:true,externalProcessingAllowed:true})]);
        await pool.query("INSERT INTO upload_records VALUES ($1,$2,$3,$4,'private.png','image/png',$5,'active','clean')",
            [upload,labeller,otherFarmer,tenant,'f'.repeat(64)]);
        await pool.query("INSERT INTO diagnosis_test_images VALUES ($1,$2,'maize','rust',$3)",[image,upload,labeller]);
        const asset=await submitDatasetAsset(submitter,image,{...input,consentId:otherConsent,datasetKey:'train-study',split:'train'});
        await reviewDatasetAsset(reviewer,asset.id,approval);
        const previous=process.env.DIAGNOSIS_TRAINING_MANIFEST_VERIFIED;
        try{
            delete process.env.DIAGNOSIS_TRAINING_MANIFEST_VERIFIED;
            await expect(trainingCandidateManifest(submitter)).rejects.toMatchObject({status:503,message:expect.stringContaining('is not available')});
            process.env.DIAGNOSIS_TRAINING_MANIFEST_VERIFIED='true';
            await expect(trainingCandidateManifest(tenantAdmin)).rejects.toMatchObject({status:403});
            const manifest=await trainingCandidateManifest(submitter);
            expect(manifest).toMatchObject({count:1,metadataOnly:true,trainingExecutionAuthorized:false,
                assets:[{asset_id:asset.id,content_hash:'f'.repeat(64),crop:'maize',label:'rust',dataset_key:'train-study'}]});
            expect(JSON.stringify(manifest)).not.toContain('private.png');
            expect(JSON.stringify(manifest)).not.toContain(otherFarmer);
            await pool.query("UPDATE data_consents SET status='withdrawn' WHERE id=$1",[otherConsent]);
            await expect(trainingCandidateManifest(submitter)).resolves.toMatchObject({count:0,assets:[]});
        }finally{
            if(previous===undefined)delete process.env.DIAGNOSIS_TRAINING_MANIFEST_VERIFIED;
            else process.env.DIAGNOSIS_TRAINING_MANIFEST_VERIFIED=previous;
        }
    });
});
