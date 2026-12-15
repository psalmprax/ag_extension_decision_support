-- Selective Data Foundry port: use the existing reviewed source policy as the
-- only rights authority. Do not copy the old decision-case/source registry migration.
BEGIN;
CREATE TABLE data_ingestion_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    policy_id UUID NOT NULL REFERENCES data_source_policies(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
    requested_by UUID REFERENCES users(id) ON DELETE SET NULL ON UPDATE NO ACTION,
    submission_hash CHAR(64) NOT NULL,
    upstream_artifact_hash CHAR(64) NOT NULL,
    source_reference TEXT NOT NULL,
    records_received INTEGER NOT NULL CHECK (records_received BETWEEN 1 AND 366),
    records_stored INTEGER NOT NULL DEFAULT 0 CHECK (records_stored BETWEEN 0 AND records_received),
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (policy_id, submission_hash)
);

CREATE TABLE agricultural_data_records (
    record_key CHAR(64) PRIMARY KEY,
    policy_id UUID NOT NULL REFERENCES data_source_policies(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
    ingestion_run_id UUID NOT NULL REFERENCES data_ingestion_runs(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
    source_version VARCHAR(120) NOT NULL,
    data_kind VARCHAR(60) NOT NULL CHECK (data_kind IN ('daily_agroclimate','soil_regional_baseline')),
    grid_latitude DOUBLE PRECISION NOT NULL CHECK (grid_latitude BETWEEN -90 AND 90 AND grid_latitude*4=trunc(grid_latitude*4)),
    grid_longitude DOUBLE PRECISION NOT NULL CHECK (grid_longitude BETWEEN -180 AND 180 AND grid_longitude*4=trunc(grid_longitude*4)),
    observed_on DATE,
    payload JSONB NOT NULL CHECK (jsonb_typeof(payload)='object'),
    license_snapshot JSONB NOT NULL CHECK (jsonb_typeof(license_snapshot)='object'),
    ingested_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((data_kind='daily_agroclimate') = (observed_on IS NOT NULL))
);
CREATE INDEX agricultural_data_records_policy_id_data_kind_observed_on_idx
    ON agricultural_data_records(policy_id,data_kind,observed_on);

-- New/revised observations have new content identities, never silent rewrites.
-- Deletion is deliberately not prohibited here: source-rights revocation and
-- retention may require governed deletion, implemented as a separate workflow.
CREATE FUNCTION prevent_agricultural_data_rewrite() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    RAISE EXCEPTION 'Agricultural observations are immutable; create a new content identity' USING ERRCODE='55000';
END;
$$;
CREATE TRIGGER agricultural_data_records_immutable BEFORE UPDATE ON agricultural_data_records
    FOR EACH ROW EXECUTE FUNCTION prevent_agricultural_data_rewrite();
COMMIT;
