-- Preserve unknown historical client-write provenance and require independently
-- verified irreversible quiescence, rather than assuming signed URL expiry drains PUTs.
BEGIN;
LOCK TABLE upload_records IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE upload_deletion_jobs IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE upload_records ADD COLUMN client_write_key VARCHAR(255);
UPDATE upload_records SET client_write_key = COALESCE(direct_staging_key, storage_key);
ALTER TABLE upload_deletion_jobs ADD COLUMN client_write_key VARCHAR(255);
ALTER TABLE upload_deletion_jobs ADD COLUMN client_write_not_before TIMESTAMP(6);
UPDATE upload_deletion_jobs SET client_write_key = COALESCE(staging_key, storage_key),
    client_write_not_before = not_before;

CREATE TABLE upload_client_write_barriers (
    storage_key VARCHAR(255) PRIMARY KEY,
    verified_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    evidence_reference TEXT NOT NULL CHECK (length(trim(evidence_reference)) BETWEEN 10 AND 2000),
    orphan_purge_authorized BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE FUNCTION protect_client_write_barrier() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    RAISE EXCEPTION 'Client write barrier evidence is immutable' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER upload_client_write_barrier_immutable BEFORE UPDATE OR DELETE ON upload_client_write_barriers
    FOR EACH ROW EXECUTE FUNCTION protect_client_write_barrier();

CREATE FUNCTION preserve_client_write_key() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        -- Rolling older writers may still create a legacy pending direct key.
        NEW.client_write_key := COALESCE(NEW.direct_staging_key,
            CASE WHEN NEW.status = 'pending' THEN NEW.storage_key END);
    ELSIF NEW.client_write_key IS DISTINCT FROM OLD.client_write_key THEN
        RAISE EXCEPTION 'Upload client-write provenance is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER upload_client_write_key_guard BEFORE INSERT OR UPDATE OF client_write_key ON upload_records
    FOR EACH ROW EXECUTE FUNCTION preserve_client_write_key();

ALTER TABLE upload_deletion_jobs ADD CONSTRAINT upload_deletion_client_write_pair_check
    CHECK ((client_write_key IS NULL) = (client_write_not_before IS NULL));

CREATE OR REPLACE FUNCTION capture_deleted_upload() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    INSERT INTO upload_deletion_jobs (upload_id, storage_key, staging_key, not_before,
                                      client_write_key, client_write_not_before)
    VALUES (OLD.id, OLD.storage_key, OLD.direct_staging_key,
            GREATEST(NOW(), OLD.created_at + INTERVAL '1 hour'),
            OLD.client_write_key,
            CASE WHEN OLD.client_write_key IS NOT NULL THEN OLD.created_at + INTERVAL '1 hour' END);
    RETURN OLD;
END;
$$;
COMMIT;
