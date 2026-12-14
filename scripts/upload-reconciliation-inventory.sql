-- Read-only application DB inventory for PR #283's proposed migrated schema.
-- Run on an authorized disposable clone first. No personal IDs, filenames,
-- storage keys, evidence references or object bytes are emitted.
-- Missing migration/table/column is an error, NOT an empty queue.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '3s';

SELECT status,
       CASE WHEN client_write_key IS NULL THEN 'no_client_write_recorded'
            WHEN direct_staging_key IS NULL THEN 'historical_or_legacy_write'
            ELSE 'staged_write' END AS write_class,
       COUNT(*) AS records, COALESCE(SUM(size_bytes),0) AS bytes,
       COUNT(*) FILTER (WHERE client_write_key IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM upload_client_write_barriers b
          WHERE b.storage_key=u.client_write_key
            AND b.verified_at>=u.created_at+INTERVAL '1 hour' AND b.verified_at<=NOW()
       )) AS missing_valid_write_evidence,
       COUNT(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM upload_promotion_intents p WHERE p.upload_id=u.id
       )) AS outstanding_intents
  FROM upload_records u
 WHERE status IN ('pending','server_pending','deletion_pending','active')
 GROUP BY 1,2 ORDER BY 1,2;

SELECT CASE WHEN direct_staging_key IS NULL THEN 'legacy' ELSE 'staged' END AS reservation_class,
       COUNT(*) AS expired_reservations, COALESCE(SUM(size_bytes),0) AS bytes,
       COUNT(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM upload_client_write_barriers b
          WHERE b.storage_key=u.client_write_key AND b.verified_at>=u.created_at+INTERVAL '1 hour'
            AND b.verified_at<=NOW()
       )) AS with_time_valid_evidence,
       COUNT(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM upload_promotion_intents p WHERE p.upload_id=u.id
       )) AS blocked_by_intent
  FROM upload_records u
 WHERE status='pending' AND created_at<NOW()-INTERVAL '1 hour'
 GROUP BY 1 ORDER BY 1;

SELECT COUNT(*) AS detached_jobs,
       COUNT(*) FILTER (WHERE not_before>NOW()) AS awaiting_minimum_time,
       COUNT(*) FILTER (WHERE client_write_key IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM upload_client_write_barriers b
          WHERE b.storage_key=j.client_write_key AND b.verified_at>=j.client_write_not_before
            AND b.verified_at<=NOW()
       )) AS missing_valid_write_evidence,
       COUNT(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM upload_promotion_intents p WHERE p.upload_id=j.upload_id
       )) AS blocked_by_intent
  FROM upload_deletion_jobs j;

SELECT kind,state,COUNT(*) AS intents,
       COUNT(*) FILTER (WHERE state='writing' AND NOT EXISTS (
         SELECT 1 FROM upload_client_write_barriers b
          WHERE b.storage_key=p.final_key AND b.orphan_purge_authorized IS TRUE
            AND b.verified_at>=p.created_at AND b.verified_at<=NOW()
       )) AS missing_orphan_ownership_and_write_evidence,
       MAX(attempts) AS maximum_attempts, MIN(created_at) AS oldest_intent_at
  FROM upload_promotion_intents p GROUP BY kind,state ORDER BY kind,state;

-- A count of zero does not establish provider-wide absence: historical
-- untracked objects, remote versions/replicas, caches and backups are separate.
ROLLBACK;
