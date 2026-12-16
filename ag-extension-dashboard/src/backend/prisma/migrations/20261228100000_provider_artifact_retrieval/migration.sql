-- Distinguish an operator-declared submission from a fresh provider response.
BEGIN;
ALTER TABLE data_ingestion_runs
 ADD COLUMN retrieval_kind VARCHAR(60) NOT NULL DEFAULT 'operator_submitted_not_provider_verified'
   CHECK (retrieval_kind IN ('operator_submitted_not_provider_verified','provider_retrieved_version_declared')),
 ADD COLUMN request_metadata JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(request_metadata)='object'),
 ADD COLUMN retrieved_at TIMESTAMP(6),
 ADD CONSTRAINT data_ingestion_retrieval_consistency CHECK (
   (retrieval_kind='provider_retrieved_version_declared')=(retrieved_at IS NOT NULL));
COMMIT;
