-- Reserve each application upload key once, across final/staging roles.
-- Deliberately retain opaque key tombstones after source or deletion-job removal.
BEGIN;
LOCK TABLE upload_records IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE upload_deletion_jobs IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE upload_object_keys (
    storage_key VARCHAR(255) PRIMARY KEY,
    registered_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Deduplicate only the same upload/key pair (a pending staged upload points
-- both columns to the same key). A collision across different identities is
-- an integrity error: abort migration for operator reconciliation.
INSERT INTO upload_object_keys (storage_key)
SELECT key FROM (
    SELECT id AS upload_id, storage_key AS key FROM upload_records
    UNION
    SELECT id, direct_staging_key FROM upload_records WHERE direct_staging_key IS NOT NULL
    UNION
    SELECT upload_id, storage_key FROM upload_deletion_jobs
    UNION
    SELECT upload_id, staging_key FROM upload_deletion_jobs WHERE staging_key IS NOT NULL
) AS existing_keys;

CREATE FUNCTION register_upload_object_keys() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO upload_object_keys(storage_key) VALUES (NEW.storage_key);
        IF NEW.direct_staging_key IS NOT NULL AND NEW.direct_staging_key <> NEW.storage_key THEN
            INSERT INTO upload_object_keys(storage_key) VALUES (NEW.direct_staging_key);
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.direct_staging_key IS DISTINCT FROM OLD.direct_staging_key THEN
        RAISE EXCEPTION 'Upload identity and staging key are immutable' USING ERRCODE = '23514';
    END IF;
    IF NEW.storage_key IS DISTINCT FROM OLD.storage_key THEN
        -- Only a pending staged upload may replace its staging reference with
        -- a fresh final key; the original staging identity remains reserved.
        IF OLD.direct_staging_key IS NULL OR OLD.storage_key <> OLD.direct_staging_key
           OR OLD.status <> 'pending' OR NEW.status <> 'active' THEN
            RAISE EXCEPTION 'Upload storage key may change only during staged activation' USING ERRCODE = '23514';
        END IF;
        INSERT INTO upload_object_keys(storage_key) VALUES (NEW.storage_key);
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER upload_key_registration
    BEFORE INSERT OR UPDATE OF id, storage_key, direct_staging_key ON upload_records
    FOR EACH ROW EXECUTE FUNCTION register_upload_object_keys();
COMMIT;
