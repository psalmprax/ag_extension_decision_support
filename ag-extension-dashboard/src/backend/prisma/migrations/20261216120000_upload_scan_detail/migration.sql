-- What the scanner said about an upload it found infected (its signature) or could not check, so
-- System health can show an administrator which uploads to look at and why.
ALTER TABLE "upload_records" ADD COLUMN IF NOT EXISTS "scan_detail" VARCHAR(200);
