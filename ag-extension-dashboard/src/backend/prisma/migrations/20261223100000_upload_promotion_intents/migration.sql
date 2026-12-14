-- Reserve and track final keys before the object write, independently of parent deletion.
BEGIN;
CREATE TABLE upload_promotion_intents (
    final_key VARCHAR(255) PRIMARY KEY REFERENCES upload_object_keys(storage_key) ON DELETE RESTRICT ON UPDATE NO ACTION,
    upload_id UUID NOT NULL,
    sha256 CHAR(64) NOT NULL,
    state VARCHAR(20) NOT NULL DEFAULT 'writing' CHECK (state IN ('writing','written','purge_pending')),
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    written_at TIMESTAMP(6),
    attempted_at TIMESTAMP(6),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    CHECK (state <> 'written' OR written_at IS NOT NULL)
);
CREATE INDEX upload_promotion_intents_upload_id_idx ON upload_promotion_intents(upload_id);
CREATE INDEX upload_promotion_intents_state_attempted_at_idx ON upload_promotion_intents(state,attempted_at);

CREATE OR REPLACE FUNCTION register_upload_object_keys() RETURNS trigger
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
        IF OLD.direct_staging_key IS NULL OR OLD.storage_key <> OLD.direct_staging_key
           OR OLD.status <> 'pending' OR NEW.status <> 'active' THEN
            RAISE EXCEPTION 'Upload storage key may change only during staged activation' USING ERRCODE = '23514';
        END IF;
        -- Serialize with the orphan worker. Only the exact reserved, written
        -- final key can be activated; a purge claim permanently disqualifies it.
        PERFORM 1 FROM upload_promotion_intents p
         WHERE p.final_key=NEW.storage_key AND p.upload_id=OLD.id
           AND p.sha256=NEW.sha256 AND p.state='written'
           AND EXISTS (SELECT 1 FROM upload_object_keys k WHERE k.storage_key=p.final_key)
         FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'A matching written promotion intent is required' USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
COMMIT;
