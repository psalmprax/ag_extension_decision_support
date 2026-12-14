import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client,Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import reviewsRouter from '@/routes/recommendationReviews';
import { getPool } from '@/services/db/pool';
import { query } from '@/services/db/query';
import { persistAdvisoryReviewIntent,deliverAdvisoryReviewIntents,advisoryReviewHealth,requeueAdvisoryReviewDeadLetters } from '@/services/knowledge/advisoryReviewOutbox';
import { enqueueKnowledgeReview } from '@/services/knowledge/reviewQueue';
import { reviewAccessSql } from '@/services/knowledge/reviewAccess';

jest.mock('@/middleware/authorize',()=>({authorize:()=> (req:express.Request,_res:express.Response,next:express.NextFunction)=>{
    req.user={userId:String(req.headers['x-test-user']),role:'farmer'} as express.Request['user'];next();
}}));
jest.mock('@/services/dataGovernanceService',()=>({getFarmerForPrincipal:jest.fn(async()=>({tenant_id:'00000000-0000-4000-8000-000000000008'}))}));
jest.mock('@/services/knowledge/reviewedAnswers',()=>({addReviewedAnswerToKnowledge:jest.fn(),validateReviewedAnswer:jest.fn()}));
jest.mock('@/services/db/pool',()=>({getPool:jest.fn()}));
jest.mock('@/services/databaseService',()=>({query:jest.requireActual('@/services/db/query').query}));
const url=process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const schema=`advisory_outbox_test_${process.pid}`;
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const owner=id(1),officer=id(2),tenantAdmin=id(3),foreignAdmin=id(4),systemAdmin=id(5),farmer=id(6),conversation=id(7),tenant=id(8),otherTenant=id(9),privateConversation=id(10);
const input={conversationId:conversation,createdBy:owner,tenantId:tenant,deliveredText:'Safe advice only',language:'en',
    metadata:{evidence:'general',review:null},recommendation:'WITHHELD private candidate '+ 'x'.repeat(12000),
    trigger:'claim_not_adjudicated' as const,provenance:{decisionHash:'fixture',sources:[{sourceId:'guide'}]}};
(url?describe:describe.skip)('transactional advisory review outbox on PostgreSQL',()=>{
    let admin:Client;let pool:Pool;
    beforeAll(async()=>{
        admin=new Client({connectionString:url});await admin.connect();await admin.query(`CREATE SCHEMA ${schema}`);
        pool=new Pool({connectionString:url,options:`-c search_path=${schema},public`,max:4});
        jest.mocked(getPool).mockReturnValue(pool);
        await pool.query(`
            CREATE TABLE users(id uuid PRIMARY KEY,role text,tenant_id uuid,is_active boolean,is_demo boolean,is_system_admin boolean,region text);
            CREATE TABLE farmers(id uuid PRIMARY KEY,user_id uuid,tenant_id uuid,assigned_officer_id uuid,is_active boolean,is_demo boolean,region text,created_at timestamp DEFAULT NOW());
            CREATE TABLE chat_conversations(id uuid PRIMARY KEY,farmer_id uuid,officer_id uuid,kind text);
            CREATE TABLE chat_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid REFERENCES chat_conversations(id),
                role varchar(20),content text,language varchar(20),metadata jsonb);
            CREATE TABLE analytics_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_type text,user_id uuid,metadata jsonb,created_at timestamp);
            CREATE TABLE recommendation_reviews(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,farmer_id uuid,
                created_by uuid,recommendation text,evidence_status text,trigger text,disposition text,
                report_id uuid,confidence numeric,status text DEFAULT 'pending',created_at timestamp DEFAULT NOW());
            CREATE TABLE knowledge_searches (id uuid PRIMARY KEY,user_id uuid NOT NULL,query text NOT NULL,answer text,reasoning text,visuals jsonb,category text,created_at timestamp DEFAULT NOW());
            CREATE TABLE reports(id uuid PRIMARY KEY,tenant_id uuid,generated_by uuid);
        `);
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20261230100000_advisory_review_outbox/migration.sql'),'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20261231100000_advisory_review_recovery/migration.sql'),'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20270101090000_manual_review_request_identity/migration.sql'),'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20270102100000_manual_review_request_tombstones/migration.sql'),'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20270103100000_knowledge_request_identity/migration.sql'),'utf8'));
        await pool.query(readFileSync(path.resolve(__dirname,'../../prisma/migrations/20270104100000_knowledge_operation_scope/migration.sql'),'utf8'));
        await pool.query("INSERT INTO users VALUES ($1,'farmer',$6,true,false,false,'A'),($2,'extension_officer',$6,true,false,false,'A'),($3,'admin',$6,true,false,false,'A'),($4,'admin',$7,true,false,false,'A'),($5,'admin',NULL,true,false,true,NULL)",[owner,officer,tenantAdmin,foreignAdmin,systemAdmin,tenant,otherTenant]);
        await pool.query("INSERT INTO farmers(id,user_id,tenant_id,assigned_officer_id,is_active,is_demo,region) VALUES ($1,$2,$3,$4,true,false,'A')",[farmer,owner,tenant,officer]);
        await pool.query("INSERT INTO chat_conversations VALUES ($1,$2,$3,'farmer_thread'),($4,NULL,$3,'officer_ai')",[conversation,farmer,officer,privateConversation]);
    });
    beforeEach(async()=>{
        await pool.query('TRUNCATE recommendation_reviews,advisory_review_intents,chat_messages,analytics_events,manual_review_request_identities,knowledge_searches,knowledge_request_identities');
        await pool.query("UPDATE farmers SET is_active=true,is_demo=false,tenant_id=$1,assigned_officer_id=$2 WHERE id=$3",[tenant,officer,farmer]);
        await pool.query("UPDATE users SET is_active=true,is_demo=false,role='farmer',tenant_id=$2 WHERE id=$1",[owner,tenant]);
    });
    afterAll(async()=>{
        if(pool)await pool.end();
        if(admin){await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await admin.end();}
    });
    async function count(table:'chat_messages'|'advisory_review_intents'|'recommendation_reviews'){
        return (await pool.query(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n;
    }
    function submitReview(key:string,recommendation='Inspect the maize leaves',userId=owner){
        const app=express();app.use(express.json());app.use('/ai/reviews',reviewsRouter);
        return request(app).post('/ai/reviews').set('x-test-user',userId).set('Idempotency-Key',key)
            .send({farmerId:farmer,recommendation});
    }
    it('commits one keyed manual review under concurrent HTTP retries and rejects conflicting payloads',async()=>{
        const responses=await Promise.all([submitReview('concurrent'),submitReview('concurrent'),submitReview('concurrent')]);
        expect(responses.map(r=>r.status).sort()).toEqual([200,200,201]);
        expect(new Set(responses.map(r=>r.body.data.id)).size).toBe(1);
        expect(await count('recommendation_reviews')).toBe(1);
        const replay=await submitReview('concurrent');
        expect(replay.status).toBe(200);
        expect(replay.body.data.id).toBe(responses[0].body.data.id);
        await submitReview('concurrent','Different advice').expect(409);
        expect(await count('recommendation_reviews')).toBe(1);
    });
    it('rejects replay after current account authorization is revoked even with stale upstream scope',async()=>{
        await submitReview('revoked').expect(201);
        await pool.query('UPDATE users SET is_active=false WHERE id=$1',[owner]);
        const response=await submitReview('revoked').expect(409);
        expect(JSON.stringify(response.body)).not.toContain('Inspect the maize leaves');
        expect(await count('recommendation_reviews')).toBe(1);
    });
    it('retains a minimal request tombstone after review deletion and refuses resurrection',async()=>{
        await submitReview('deleted-key').expect(201);
        await pool.query('DELETE FROM recommendation_reviews');
        const rows=(await pool.query('SELECT * FROM manual_review_request_identities')).rows;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual({created_by:owner,request_key_hash:expect.stringMatching(/^[0-9a-f]{64}$/),created_at:expect.any(Date)});
        await submitReview('deleted-key').expect(409);
        await submitReview('deleted-key','Different advice').expect(409);
        expect(await count('recommendation_reviews')).toBe(0);
        await submitReview('new-key').expect(201);
    });
    it('does not consume a request identity when its database insert is rolled back',async()=>{
        await pool.query('ALTER TABLE recommendation_reviews ADD CONSTRAINT fixture_manual_refusal CHECK (false) NOT VALID');
        try{
            await submitReview('rolled-back').expect(500);
            expect(await count('recommendation_reviews')).toBe(0);
            expect((await pool.query('SELECT * FROM manual_review_request_identities')).rows).toHaveLength(0);
        }finally{await pool.query('ALTER TABLE recommendation_reviews DROP CONSTRAINT fixture_manual_refusal');}
        await submitReview('rolled-back').expect(201);
        await submitReview('rolled-back').expect(200);
        expect(await count('recommendation_reviews')).toBe(1);
    });
    it('persists standalone knowledge evidence only for a currently authorized farmer',async()=>{
        const request={userId:owner,expectedTenantId:tenant,history:{answer:'Safe guidance'},question:'Private question',recommendation:'Private answer',trigger:'no_sources' as const};
        await pool.query('UPDATE users SET tenant_id=$1 WHERE id=$2',[otherTenant,owner]);
        await expect(enqueueKnowledgeReview(request)).resolves.toBeNull();
        await pool.query('UPDATE users SET tenant_id=$1,is_active=false WHERE id=$2',[tenant,owner]);
        await expect(enqueueKnowledgeReview(request)).resolves.toBeNull();
        await pool.query('UPDATE users SET is_active=true,is_demo=true WHERE id=$1',[owner]);
        await expect(enqueueKnowledgeReview(request)).resolves.toBeNull();
        await pool.query('UPDATE users SET is_demo=false WHERE id=$1',[owner]);
        await pool.query('UPDATE farmers SET is_demo=true WHERE id=$1',[farmer]);
        await expect(enqueueKnowledgeReview(request)).resolves.toBeNull();
        await pool.query('UPDATE farmers SET is_demo=false,is_active=NULL WHERE id=$1',[farmer]);
        await expect(enqueueKnowledgeReview(request)).resolves.toBeNull();
        await pool.query('UPDATE farmers SET is_active=true WHERE id=$1',[farmer]);
        await expect(enqueueKnowledgeReview({...request,userId:officer})).resolves.toBeNull();
        expect(await count('recommendation_reviews')).toBe(0);
        await expect(enqueueKnowledgeReview(request)).resolves.toEqual(expect.any(String));
        expect((await pool.query('SELECT tenant_id,farmer_id,created_by,recommendation FROM recommendation_reviews')).rows)
            .toEqual([{tenant_id:tenant,farmer_id:farmer,created_by:owner,recommendation:'Question:\nPrivate question\n\nAnswer:\nPrivate answer'}]);
    });
    it('commits safe message with private intent and atomically delivers once across competing workers',async()=>{
        const result=await persistAdvisoryReviewIntent(input);
        expect(result).toMatchObject({queued:true,message:{content:input.deliveredText,metadata:{review:input.trigger,reviewDelivery:'durable_intent'}}});
        expect(JSON.stringify(result)).not.toContain('WITHHELD');
        expect(await count('advisory_review_intents')).toBe(1);
        const workers=await Promise.all([deliverAdvisoryReviewIntents(),deliverAdvisoryReviewIntents()]);
        expect(workers.reduce((sum,w)=>sum+w.delivered,0)).toBe(1);
        expect(await count('advisory_review_intents')).toBe(0);
        const rows=(await pool.query('SELECT source_message_id,recommendation,review_provenance FROM recommendation_reviews')).rows;
        expect(rows).toEqual([{source_message_id:result?.message.id,recommendation:input.recommendation,review_provenance:input.provenance}]);
        await expect(deliverAdvisoryReviewIntents()).resolves.toMatchObject({delivered:0});
    });
    it('rolls back the safe message on a failed intent insert, preserving truthful status',async()=>{
        await pool.query("ALTER TABLE advisory_review_intents ADD CONSTRAINT fixture_refusal CHECK (false) NOT VALID");
        try{
            await expect(persistAdvisoryReviewIntent(input)).rejects.toMatchObject({code:'23514'});
            expect(await count('chat_messages')).toBe(0);
            expect(await count('advisory_review_intents')).toBe(0);
        }finally{await pool.query('ALTER TABLE advisory_review_intents DROP CONSTRAINT fixture_refusal');}
    });
    it('retries failed review delivery and retains dead-letter evidence without duplicating messages',async()=>{
        await persistAdvisoryReviewIntent(input);
        await pool.query("ALTER TABLE recommendation_reviews ADD CONSTRAINT fixture_refusal CHECK (false) NOT VALID");
        try{
            await expect(deliverAdvisoryReviewIntents()).resolves.toMatchObject({delivered:0,deadLetters:0});
            expect((await pool.query('SELECT attempts FROM advisory_review_intents')).rows[0].attempts).toBe(1);
            await pool.query('UPDATE advisory_review_intents SET attempts=7,next_attempt_at=NOW()');
            await expect(deliverAdvisoryReviewIntents()).resolves.toMatchObject({delivered:0,deadLetters:1});
            expect(await count('chat_messages')).toBe(1);
            expect(await count('advisory_review_intents')).toBe(1);
        }finally{await pool.query('ALTER TABLE recommendation_reviews DROP CONSTRAINT fixture_refusal');}
        await expect(deliverAdvisoryReviewIntents()).resolves.toMatchObject({delivered:0,deadLetters:1});
        await expect(requeueAdvisoryReviewDeadLetters(tenantAdmin)).resolves.toBeNull();
        await expect(advisoryReviewHealth(tenantAdmin)).resolves.toBeNull();
        await expect(advisoryReviewHealth(systemAdmin)).resolves.toMatchObject({pending:0,dead_letters:1,exhausted:0});
        await expect(requeueAdvisoryReviewDeadLetters(systemAdmin)).resolves.toBe(1);
        expect((await pool.query('SELECT recovery_generation FROM advisory_review_intents')).rows[0].recovery_generation).toBe(1);
        expect((await pool.query('SELECT event_type,metadata FROM analytics_events')).rows).toEqual([{event_type:'advisory_review_dead_letters_requeued',metadata:{requeued:1,maximumRecoveryGenerations:3}}]);
        await expect(deliverAdvisoryReviewIntents()).resolves.toMatchObject({delivered:1,deadLetters:0});
        expect(await count('recommendation_reviews')).toBe(1);
    });
    it('reports an empty backlog accurately and never restarts exhausted or unauthorized dead letters',async()=>{
        await expect(advisoryReviewHealth(systemAdmin)).resolves.toMatchObject({pending:0,due:0,dead_letters:0,exhausted:0});
        await persistAdvisoryReviewIntent(input);
        await pool.query('UPDATE advisory_review_intents SET attempts=8,recovery_generation=3,dead_letter_at=NOW()');
        await expect(advisoryReviewHealth(systemAdmin)).resolves.toMatchObject({dead_letters:1,exhausted:1});
        await expect(requeueAdvisoryReviewDeadLetters(systemAdmin)).resolves.toBe(0);
        await pool.query('UPDATE users SET is_active=false WHERE id=$1',[systemAdmin]);
        try{
            await expect(requeueAdvisoryReviewDeadLetters(systemAdmin)).resolves.toBeNull();
            await expect(advisoryReviewHealth(systemAdmin)).resolves.toBeNull();
        }finally{await pool.query('UPDATE users SET is_active=true WHERE id=$1',[systemAdmin]);}
    });
    it('atomically records an officer correction but never allows a farmer or unrelated tenant to post as an officer',async()=>{
        const correction={...input,createdBy:officer,messageRole:'officer' as const,tenantId:null,
            metadata:{senderId:officer,aiDraft:{edited:true}},trigger:'officer_edit' as const};
        await expect(persistAdvisoryReviewIntent({...correction,createdBy:owner})).resolves.toBeNull();
        await expect(persistAdvisoryReviewIntent({...correction,createdBy:foreignAdmin})).resolves.toBeNull();
        const result=await persistAdvisoryReviewIntent(correction);
        expect(result).toMatchObject({queued:true,message:{role:'officer',content:input.deliveredText,metadata:{senderId:officer,aiDraft:{edited:true}}}});
        expect(JSON.stringify(result)).not.toContain('WITHHELD');
        await expect(deliverAdvisoryReviewIntents()).resolves.toMatchObject({delivered:1});
        expect((await pool.query('SELECT source_message_id,created_by,trigger FROM recommendation_reviews')).rows)
            .toEqual([{source_message_id:result?.message.id,created_by:officer,trigger:'officer_edit'}]);
    });
    it('denies cross-tenant submission and keeps private officer chat out of farmer reviews',async()=>{
        await expect(persistAdvisoryReviewIntent({...input,createdBy:foreignAdmin})).resolves.toBeNull();
        await expect(persistAdvisoryReviewIntent({...input,tenantId:otherTenant})).resolves.toBeNull();
        expect(await count('chat_messages')).toBe(0);
        await expect(persistAdvisoryReviewIntent({...input,conversationId:privateConversation,createdBy:officer})).resolves.toMatchObject({queued:false});
        expect(await count('advisory_review_intents')).toBe(0);
    });
    it('allows only current staff scope and an explicitly designated platform admin to read candidate evidence',async()=>{
        await persistAdvisoryReviewIntent(input);await deliverAdvisoryReviewIntents();
        for(const [viewer,expected] of [[owner,0],[officer,1],[tenantAdmin,1],[foreignAdmin,0],[systemAdmin,1]] as const){
            const result=await query(`SELECT r.id FROM recommendation_reviews r WHERE ${reviewAccessSql('r','$1')}`,[viewer]);
            expect(result.rows).toHaveLength(expected);
        }
        await pool.query('UPDATE farmers SET tenant_id=$1 WHERE id=$2',[otherTenant,farmer]);
        const transferred=await query(`SELECT r.id FROM recommendation_reviews r WHERE ${reviewAccessSql('r','$1')}`,[foreignAdmin]);
        expect(transferred.rows).toEqual([]);
    });
    it('cancels pending intent on deactivation and redacts delivered provenance on message withdrawal',async()=>{
        await persistAdvisoryReviewIntent(input);
        await pool.query('UPDATE farmers SET is_active=false WHERE id=$1',[farmer]);
        expect(await count('advisory_review_intents')).toBe(0);
        await pool.query('UPDATE farmers SET is_active=true WHERE id=$1',[farmer]);
        const result=await persistAdvisoryReviewIntent(input);await deliverAdvisoryReviewIntents();
        await pool.query("UPDATE chat_messages SET content='[deleted]' WHERE id=$1",[result?.message.id]);
        expect((await pool.query('SELECT recommendation,review_provenance FROM recommendation_reviews')).rows)
            .toEqual([{recommendation:'[deleted]',review_provenance:null}]);
    });
});
