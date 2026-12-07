-- A file the scanner cannot check (too large for its time or size limit) must not block the uploads
-- queued behind it: each attempt is counted, and after a few the upload is marked 'scan_failed'.
ALTER TABLE "upload_records" ADD COLUMN IF NOT EXISTS "scan_attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "upload_records" ADD COLUMN IF NOT EXISTS "scan_attempted_at" TIMESTAMP(6);

-- Uploads stored before scans were recorded may never have been scanned (uploads were accepted
-- while the scanner was down): they wait for a scan like any other.
UPDATE "upload_records" SET "scan_status" = 'pending' WHERE "scan_status" IS NULL AND "status" = 'active';
