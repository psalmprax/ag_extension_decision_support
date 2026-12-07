-- Whether an upload was checked for malware: 'clean', 'pending' (accepted while the scanner was
-- unreachable; scanned when it answers again), 'skipped' (no scanner was set up), 'infected'
-- (found after it was accepted: the upload is then quarantined and no longer served).
-- NULL: stored before this was recorded.
ALTER TABLE "upload_records" ADD COLUMN IF NOT EXISTS "scan_status" VARCHAR(20);
CREATE INDEX IF NOT EXISTS "upload_records_scan_status_idx" ON "upload_records"("scan_status");
