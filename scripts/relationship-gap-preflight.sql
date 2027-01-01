-- Operator-only read-only inventory before the legacy-relationship migration.
-- Run with psql -X -v ON_ERROR_STOP=1 against the confirmed stage/production clone.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = public, pg_catalog;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '5s';

SELECT current_database() AS database_name, transaction_timestamp() AS checked_at;
SELECT 'sms_history_sender_id_fkey' AS relationship, count(*) AS orphan_count
  FROM sms_history s WHERE s.sender_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.sender_id)
UNION ALL SELECT 'sms_history_farmer_id_fkey', count(*)
  FROM sms_history s WHERE s.farmer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM farmers f WHERE f.id = s.farmer_id)
UNION ALL SELECT 'outreach_messages_farmer_id_fkey', count(*)
  FROM outreach_messages s WHERE s.farmer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM farmers f WHERE f.id = s.farmer_id)
UNION ALL SELECT 'transaction_submissions_verified_by_fkey', count(*)
  FROM transaction_submissions s WHERE s.verified_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.verified_by)
UNION ALL SELECT 'shares_created_by_fkey', count(*)
  FROM shares s WHERE s.created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.created_by);

SELECT conrelid::regclass AS relation, conname, convalidated, pg_get_constraintdef(oid) AS definition
  FROM pg_constraint WHERE contype = 'f' AND conrelid IN
  ('sms_history'::regclass, 'outreach_messages'::regclass, 'transaction_submissions'::regclass, 'shares'::regclass)
  ORDER BY conrelid::regclass::text, conname;
SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
  AND tablename IN ('sms_history','outreach_messages','transaction_submissions','shares','soil_lab_results')
  ORDER BY tablename, indexname;
ROLLBACK;
