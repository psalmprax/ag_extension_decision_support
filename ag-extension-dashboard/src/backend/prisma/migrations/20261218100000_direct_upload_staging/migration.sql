-- Keep the client-writable staging identity separate from the verified final object.
ALTER TABLE upload_records ADD COLUMN direct_staging_key VARCHAR(255);
CREATE UNIQUE INDEX upload_records_direct_staging_key_key ON upload_records (direct_staging_key);
-- Old direct upload rows intentionally remain NULL; they are not eligible for staged promotion.
ALTER TABLE upload_records ADD CONSTRAINT upload_records_direct_staging_identity_check
CHECK (direct_staging_key IS NULL OR
       (direct_staging_key LIKE 'direct-staging-%' AND
        (status <> 'active' OR storage_key <> direct_staging_key)));
