-- The existing Prisma model declares both indexes, but migration replay
-- reported them missing. Preserve existing constraints and deletion semantics.
-- Ordinary indexes on these actor FKs support account lifecycle queries.
CREATE INDEX IF NOT EXISTS "data_consents_recorded_by_idx"
    ON "data_consents" ("recorded_by");
CREATE INDEX IF NOT EXISTS "data_export_requests_requested_by_idx"
    ON "data_export_requests" ("requested_by");
