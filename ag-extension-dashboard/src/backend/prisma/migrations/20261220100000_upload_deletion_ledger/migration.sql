-- A deletion intent must survive the deletion of its owner or upload record.
-- This table has no foreign keys back to personal or media records.
CREATE TABLE upload_deletion_jobs (
  upload_id UUID PRIMARY KEY,
  storage_key VARCHAR(255) NOT NULL,
  staging_key VARCHAR(255),
  not_before TIMESTAMP(6) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  attempted_at TIMESTAMP(6),
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX upload_deletion_jobs_not_before_attempted_at_idx
  ON upload_deletion_jobs (not_before, attempted_at);

-- Capture a hard deletion in the same transaction, including FK cascades.
-- Queue even acknowledged rows conservatively; object removal is idempotent.
-- The one-hour grace also covers legacy recently issued direct PUTs.
CREATE FUNCTION capture_deleted_upload() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  INSERT INTO upload_deletion_jobs (upload_id, storage_key, staging_key, not_before)
  VALUES (OLD.id, OLD.storage_key, OLD.direct_staging_key,
          GREATEST(NOW(), OLD.created_at + INTERVAL '1 hour'));
  -- A duplicate identity is an integrity conflict, not a successful capture.
  -- Abort the source deletion rather than silently lose its object keys.
  RETURN OLD;
END;
$$;
CREATE TRIGGER upload_deletion_capture AFTER DELETE ON upload_records
  FOR EACH ROW EXECUTE FUNCTION capture_deleted_upload();
