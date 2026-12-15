-- Ordinary server uploads also reserve their record and permanent key before
-- any external PUT. Existing promotion rows retain their staged meaning.
BEGIN;
ALTER TABLE upload_promotion_intents ADD COLUMN kind VARCHAR(20) NOT NULL DEFAULT 'staged'
    CHECK (kind IN ('staged','standard'));
CREATE FUNCTION guard_standard_upload_activation() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF OLD.status='server_pending' AND NEW.status='active' THEN
        IF NEW.storage_key IS DISTINCT FROM OLD.storage_key OR NEW.direct_staging_key IS NOT NULL THEN
            RAISE EXCEPTION 'Invalid standard upload activation' USING ERRCODE='23514';
        END IF;
        PERFORM 1 FROM upload_promotion_intents p
         WHERE p.final_key=OLD.storage_key AND p.upload_id=OLD.id
           AND p.sha256=NEW.sha256 AND p.kind='standard' AND p.state='written'
         FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Matching written standard upload intent required' USING ERRCODE='23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER standard_upload_activation_guard
 BEFORE UPDATE OF status ON upload_records FOR EACH ROW EXECUTE FUNCTION guard_standard_upload_activation();
COMMIT;
