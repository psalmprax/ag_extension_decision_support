import { query } from '@/services/databaseService';
import type { ChatMessageRow } from '@/types/rowTypes';
import type { ReviewTrigger } from './reviewQueue';
import { reviewFarmerAccessSql } from './reviewAccess';

// Actual current database roles; never trust the claimed caller role or the
// automatic-answer pseudo-role. Tenant IDs must agree with the context used.
const FARMER_SCOPE = reviewFarmerAccessSql('f','u',true);
export interface AdvisoryReviewInput {
    conversationId:string; createdBy:string; tenantId:string|null; deliveredText:string; language?:string;
    metadata:object; recommendation:string; trigger:ReviewTrigger; provenance:object;
    /** Internal, never accepted from a request body. Officer edits use current DB scope. */
    messageRole?:'assistant'|'officer';
}
let activeWrites=0;
export async function persistAdvisoryReviewIntent(input:AdvisoryReviewInput):Promise<{message:ChatMessageRow;queued:boolean}|null>{
    if(activeWrites>=2)return null;
    activeWrites++;
    try {
    const {rows}=await query<ChatMessageRow & {review_queued:boolean}>(
        `WITH eligible AS MATERIALIZED (
           SELECT cv.id,f.id AS farmer_id,f.tenant_id
             FROM chat_conversations cv JOIN farmers f ON f.id=cv.farmer_id
             JOIN users u ON u.id=$2
            WHERE cv.id=$1 AND cv.kind='farmer_thread'
              AND (($10::text='assistant' AND f.tenant_id IS NOT DISTINCT FROM $3::uuid)
                OR ($10='officer' AND u.role IN ('admin','regional_manager','extension_officer')))
              AND ${FARMER_SCOPE}
            FOR SHARE OF cv,f,u
        ), private_thread AS MATERIALIZED (
           SELECT cv.id FROM chat_conversations cv JOIN users u ON u.id=$2
             WHERE cv.id=$1 AND cv.kind='officer_ai' AND cv.officer_id=u.id
               AND u.is_active IS TRUE AND u.is_demo IS NOT TRUE
               AND ($10::text='assistant' OR u.role IN ('admin','regional_manager','extension_officer')) FOR SHARE OF cv,u
        ), message AS (
           INSERT INTO chat_messages(conversation_id,role,content,language,metadata)
           SELECT id,$10::text,$4,$5,$6::jsonb||jsonb_build_object('review',$8::text,'reviewDelivery','durable_intent')
             FROM eligible
           UNION ALL
           SELECT id,$10::text,$4,$5,$6::jsonb FROM private_thread
           RETURNING *
        ), intent AS (
           INSERT INTO advisory_review_intents(message_id,farmer_id,tenant_id,created_by,recommendation,trigger,provenance)
           SELECT m.id,e.farmer_id,e.tenant_id,$2,$7,$8,$9::jsonb
             FROM message m JOIN eligible e ON e.id=m.conversation_id RETURNING message_id
        )
        SELECT m.*,EXISTS(SELECT 1 FROM intent i WHERE i.message_id=m.id) AS review_queued FROM message m`,
        [input.conversationId,input.createdBy,input.tenantId,input.deliveredText,input.language??null,
         JSON.stringify(input.metadata),input.recommendation,input.trigger,JSON.stringify(input.provenance),input.messageRole??'assistant'],
        {statementTimeoutMs:1500});
    if(!rows[0])return null;
    const {review_queued,...message}=rows[0];
    return {message,queued:review_queued===true};
    } finally { activeWrites--; }
}
interface Job {message_id:string;attempts:number;recovery_generation:number}
export async function deliverAdvisoryReviewIntents():Promise<{delivered:number;deadLetters:number}>{
    const jobs=await query<Job>(
        `SELECT message_id,attempts,recovery_generation FROM advisory_review_intents WHERE dead_letter_at IS NULL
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
                      AND i.attempts=$2 AND i.recovery_generation=$3 FOR UPDATE SKIP LOCKED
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
                [job.message_id,job.attempts,job.recovery_generation],{statementTimeoutMs:1500});
            if(result.rows[0]?.delivered)delivered++;
        }catch{
            // A failed transaction leaves the original intent intact. A stale
            // retry cannot advance the generation of a different worker's claim.
            await query(`UPDATE advisory_review_intents SET attempts=attempts+1,
                 next_attempt_at=NOW()+LEAST(3600,30*POWER(2,attempts)) * INTERVAL '1 second',
                 dead_letter_at=CASE WHEN attempts+1>=8 THEN NOW() ELSE NULL END
               WHERE message_id=$1 AND attempts=$2 AND recovery_generation=$3 AND dead_letter_at IS NULL`,
               [job.message_id,job.attempts,job.recovery_generation],{statementTimeoutMs:1500});
        }
    }
    const count=await query<{n:number}>('SELECT COUNT(*)::int AS n FROM advisory_review_intents WHERE dead_letter_at IS NOT NULL',[],{statementTimeoutMs:1500});
    return {delivered,deadLetters:count.rows[0]?.n??0};
}

// Metadata-only operations. A current system admin is required in the SQL
// statement itself, even if the request middleware already checked the role.
const CURRENT_OPERATOR = "SELECT id FROM users WHERE id=$1 AND role='admin' AND is_system_admin IS TRUE AND is_active IS TRUE AND is_demo IS NOT TRUE";
export interface AdvisoryReviewHealth {pending:number;due:number;dead_letters:number;exhausted:number;oldest_pending_at:Date|null}
export async function advisoryReviewHealth(userId:string):Promise<AdvisoryReviewHealth|null>{
    const {rows}=await query<AdvisoryReviewHealth>(
        `WITH operator AS MATERIALIZED (${CURRENT_OPERATOR})
        SELECT COUNT(i.message_id) FILTER(WHERE i.dead_letter_at IS NULL)::int AS pending,
               COUNT(*) FILTER(WHERE i.dead_letter_at IS NULL AND i.next_attempt_at<=NOW())::int AS due,
               COUNT(*) FILTER(WHERE i.dead_letter_at IS NOT NULL)::int AS dead_letters,
               COUNT(*) FILTER(WHERE i.dead_letter_at IS NOT NULL AND i.recovery_generation>=3)::int AS exhausted,
               MIN(i.created_at) FILTER(WHERE i.dead_letter_at IS NULL) AS oldest_pending_at
          FROM operator o LEFT JOIN advisory_review_intents i ON TRUE
         GROUP BY o.id`,
        [userId],{statementTimeoutMs:1500});
    return rows[0]??null;
}
export async function requeueAdvisoryReviewDeadLetters(userId:string):Promise<number|null>{
    const {rows}=await query<{requeued:number}>(
        `WITH operator AS MATERIALIZED (${CURRENT_OPERATOR} FOR SHARE),
        candidates AS MATERIALIZED (
            SELECT i.message_id FROM advisory_review_intents i CROSS JOIN operator o
             WHERE i.dead_letter_at IS NOT NULL AND i.recovery_generation<3
             ORDER BY i.dead_letter_at,i.message_id LIMIT 20 FOR UPDATE OF i SKIP LOCKED
        ), changed AS (
            UPDATE advisory_review_intents i SET attempts=0,recovery_generation=i.recovery_generation+1,
              dead_letter_at=NULL,next_attempt_at=NOW()
             FROM candidates c WHERE i.message_id=c.message_id RETURNING i.message_id
        ), audited AS (
            INSERT INTO analytics_events(event_type,user_id,metadata,created_at)
            SELECT 'advisory_review_dead_letters_requeued',o.id,
                jsonb_build_object('requeued',(SELECT COUNT(*) FROM changed),'maximumRecoveryGenerations',3),NOW()
            FROM operator o RETURNING id
        )
        SELECT (SELECT COUNT(*)::int FROM changed) AS requeued FROM audited`,
        [userId],{statementTimeoutMs:1500});
    return rows[0]?.requeued??null;
}
