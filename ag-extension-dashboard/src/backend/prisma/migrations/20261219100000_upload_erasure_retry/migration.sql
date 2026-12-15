-- Do not infer physical deletion from older logically deleted rows.
ALTER TABLE upload_records ADD COLUMN purge_attempted_at TIMESTAMP(6);
ALTER TABLE upload_records ADD COLUMN purge_confirmed_at TIMESTAMP(6);
CREATE INDEX upload_records_status_purge_attempted_at_idx ON upload_records (status, purge_attempted_at);
