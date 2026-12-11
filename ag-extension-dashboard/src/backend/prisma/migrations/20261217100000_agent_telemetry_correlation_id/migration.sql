-- agent_telemetry tables created before correlation_id existed got the column from the
-- telemetry service at startup (ALTER TABLE ... ADD COLUMN IF NOT EXISTS). That runtime DDL is
-- gone, and 20261115120000_consolidate_runtime_ddl only creates the table when it is missing, so
-- such a table would keep lacking the column. Idempotent: a no-op where the column exists.
ALTER TABLE agent_telemetry ADD COLUMN IF NOT EXISTS correlation_id VARCHAR(128);
