import { query } from '@/services/databaseService';
import type { ChatMessageRow } from '@/types/rowTypes';
import type { ReviewTrigger } from './reviewQueue';

// Actual current database roles; never trust the claimed caller role or the
// automatic-answer pseudo-role. Tenant IDs must agree with the context used.
const FARMER_SCOPE = `f.is_active IS TRUE AND f.is_demo IS NOT TRUE AND u.is_active IS TRUE AND u.is_demo IS NOT TRUE
 AND (f.user_id=u.id OR (u.role='admin' AND u.is_system_admin IS TRUE)
      OR (f.tenant_id IS NOT NULL AND u.tenant_id=f.tenant_id AND
         (u.role='admin' OR (u.role='extension_officer' AND f.assigned_officer_id=u.id)
          OR (u.role='regional_manager' AND f.region=u.region))))`;
export interface AdvisoryReviewInput {
    conversationId:string; createdBy:string; tenantId:string|null; deliveredText:string; language?:string;
    metadata:object; recommendation:string; trigger:ReviewTrigger; provenance:object;
}
export async function persistAdvisoryReviewIntent(input:AdvisoryReviewInput):Promise<{message:ChatMessageRow;queued:boolean}|null>{
    const {rows}=await query<ChatMessageRow & {review_queued:boolean}>(
        `WITH eligible AS MATERIALIZED (
           SELECT cv.id,f.id AS farmer_id,f.tenant_id
             FROM chat_conversations cv JOIN farmers f ON f.id=cv.farmer_id
             JOIN users u ON u.id=$2
            WHERE cv.id=$1 AND cv.kind='farmer_thread' AND f.tenant_id IS NOT DISTINCT FROM $3::uuid
              AND ${FARMER_SCOPE}
            FOR SHARE OF cv,f,u
        ), private_thread AS MATERIALIZED (
           SELECT cv.id FROM chat_conversations cv JOIN users u ON u.id=$2
             WHERE cv.id=$1 AND cv.kind='officer_ai' AND cv.officer_id=u.id
               AND u.is_active IS TRUE AND u.is_demo IS NOT TRUE FOR SHARE OF cv,u
        ), message AS (
           INSERT INTO chat_messages(conversation_id,role,content,language,metadata)
           SELECT id,'assistant',$4,$5,$6::jsonb||jsonb_build_object('review',$8::text,'reviewDelivery','durable_intent')
             FROM eligible
           UNION ALL
           SELECT id,'assistant',$4,$5,$6::jsonb FROM private_thread
           RETURNING *
        ), intent AS (
           INSERT INTO advisory_review_intents(message_id,farmer_id,tenant_id,created_by,recommendation,trigger,provenance)
           SELECT m.id,e.farmer_id,e.tenant_id,$2,$7,$8,$9::jsonb
             FROM message m JOIN eligible e ON e.id=m.conversation_id RETURNING message_id
        )
        SELECT m.*,EXISTS(SELECT 1 FROM intent i WHERE i.message_id=m.id) AS review_queued FROM message m`,
        [input.conversationId,input.createdBy,input.tenantId,input.deliveredText,input.language??null,
         JSON.stringify(input.metadata),input.recommendation,input.trigger,JSON.stringify(input.provenance)],
        {statementTimeoutMs:1500});
    if(!rows[0])return null;
    const {review_queued,...message}=rows[0];
    return {message,queued:review_queued===true};
}
interface Job {message_id:string;attempts:number}
export async function deliverAdvisoryReviewIntents():Promise<{delivered:number;deadLetters:number}>{
    const jobs=await query<Job>(
        `SELECT message_id,attempts FROM advisory_review_intents WHERE dead_letter_at IS NULL
          AND next_attempt_at<=NOW() ORDER BY next_attempt_at,created_at,message_id LIMIT 20`,[],{statementTimeoutMs:1500});
    let delivered=0;
    for(const job of jobs.rows){
        try{
            const result=await query<{delivered:boolean}>(
                `WITH scope AS MATERIALIZED (
                    SELECT i.message_id FROM advisory_review_intents i
                    JOIN chat_messages m ON m.id=i.message_id
                    JOIN chat_conversations cv ON cv.id=m.conversation_id AND cv.farmer_id=i.farmer_id AND cv.kind='farmer_thread'
                    JOIN farmers f ON f.id=i.farmer_id JOIN users u ON u.id=i.created_by
                    WHERE i.message_id=$1 AND f.tenant_id IS NOT DISTINCT FROM i.tenant_id
                      AND m.content<>'[deleted]' AND ${FARMER_SCOPE} FOR SHARE OF f,u,cv,m
                ), claimed AS MATERIALIZED (
                    SELECT i.* FROM advisory_review_intents i WHERE i.message_id=$1
                      AND i.dead_letter_at IS NULL AND i.next_attempt_at<=NOW()
                      AND i.attempts=$2 FOR UPDATE SKIP LOCKED
                ), inserted AS (
                    INSERT INTO recommendation_reviews(tenant_id,farmer_id,created_by,recommendation,evidence_status,trigger,source_message_id,review_provenance)
                    SELECT c.tenant_id,c.farmer_id,c.created_by,c.recommendation,'no_verified_source',c.trigger,c.message_id,c.provenance
                      FROM claimed c JOIN scope s ON s.message_id=c.message_id
                    ON CONFLICT(source_message_id) DO NOTHING RETURNING source_message_id
                ), settled AS (
                    DELETE FROM advisory_review_intents i USING claimed c WHERE i.message_id=c.message_id
                      AND (NOT EXISTS(SELECT 1 FROM scope) OR EXISTS(SELECT 1 FROM inserted)
                       OR EXISTS(SELECT 1 FROM recommendation_reviews r WHERE r.source_message_id=c.message_id))
                    RETURNING i.message_id
                )
                SELECT EXISTS(SELECT 1 FROM inserted) AND EXISTS(SELECT 1 FROM settled) AS delivered`,
                [job.message_id,job.attempts],{statementTimeoutMs:1500});
            if(result.rows[0]?.delivered)delivered++;
        }catch{
            // A failed transaction leaves the original intent intact. A stale
            // retry cannot advance the generation of a different worker's claim.
            await query(`UPDATE advisory_review_intents SET attempts=attempts+1,
                 next_attempt_at=NOW()+LEAST(3600,30*POWER(2,attempts)) * INTERVAL '1 second',
                 dead_letter_at=CASE WHEN attempts+1>=8 THEN NOW() ELSE NULL END
               WHERE message_id=$1 AND attempts=$2 AND dead_letter_at IS NULL`,
               [job.message_id,job.attempts],{statementTimeoutMs:1500});
        }
    }
    const count=await query<{n:number}>('SELECT COUNT(*)::int AS n FROM advisory_review_intents WHERE dead_letter_at IS NOT NULL',[],{statementTimeoutMs:1500});
    return {delivered,deadLetters:count.rows[0]?.n??0};
}
