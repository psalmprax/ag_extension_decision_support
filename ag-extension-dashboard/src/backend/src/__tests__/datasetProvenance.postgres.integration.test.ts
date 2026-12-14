import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client, Pool, type PoolClient } from 'pg';
import { query, withTransaction } from '@/services/databaseService';
import { submitDatasetAsset, reviewDatasetAsset, datasetAssetSchema } from '@/services/diagnosisTests/datasetProvenance';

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
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20261212120000_data_source_policy_registry/migration.sql'),'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20261226100000_diagnosis_dataset_provenance/migration.sql'),'utf8'));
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
        // Fixture restores consent solely to test independent split binding.
        await pool.query("UPDATE data_consents SET status='granted' WHERE id=$1",[consent]);
    });
    it('refuses another split for the same farmer even if dataset and bytes differ',async()=>{
        await expect(submitDatasetAsset(submitter,id(31),{...input,datasetKey:'different',split:'train'})).rejects.toMatchObject({status:409});
        await expect(submitDatasetAsset(submitter,id(32),{...input,datasetKey:'different',split:'test'})).resolves.toMatchObject({reviewStatus:'pending'});
    });
    it('invalidates an approved asset if the current label or scan status changes',async()=>{
        await pool.query("UPDATE diagnosis_test_images SET label='other' WHERE id=$1",[id(30)]);
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM diagnosis_eligible_evaluation_assets')).rows[0].n).toBe(0);
        await pool.query("UPDATE diagnosis_test_images SET label='rust' WHERE id=$1",[id(30)]);
        await pool.query("UPDATE upload_records SET scan_status='scan_failed' WHERE id=$1",[id(10)]);
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM diagnosis_eligible_evaluation_assets')).rows[0].n).toBe(0);
    });
});
