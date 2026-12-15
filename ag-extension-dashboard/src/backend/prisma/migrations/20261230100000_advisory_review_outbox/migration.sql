BEGIN;
ALTER TABLE recommendation_reviews
 ADD COLUMN source_message_id uuid UNIQUE REFERENCES chat_messages(id) ON DELETE CASCADE ON UPDATE NO ACTION,
 ADD COLUMN review_provenance jsonb;
CREATE TABLE advisory_review_intents (
 message_id uuid PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE ON UPDATE NO ACTION,
 farmer_id uuid NOT NULL REFERENCES farmers(id) ON DELETE CASCADE ON UPDATE NO ACTION,
 tenant_id uuid,
 created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE NO ACTION,
 recommendation text NOT NULL,
 trigger varchar(40) NOT NULL,
 provenance jsonb NOT NULL CHECK (jsonb_typeof(provenance)='object'),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
 next_attempt_at timestamp(6) NOT NULL DEFAULT now(),
 dead_letter_at timestamp(6),
 created_at timestamp(6) NOT NULL DEFAULT now()
);
CREATE INDEX advisory_review_intents_farmer_id_idx ON advisory_review_intents(farmer_id);
CREATE INDEX advisory_review_intents_created_by_idx ON advisory_review_intents(created_by);
CREATE INDEX advisory_review_intents_dead_letter_at_next_attempt_at_idx ON advisory_review_intents(dead_letter_at,next_attempt_at);

CREATE FUNCTION clear_review_intents_on_farmer_change() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $farmer$
BEGIN
 IF NEW.is_active IS DISTINCT FROM OLD.is_active OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.is_demo IS DISTINCT FROM OLD.is_demo OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.assigned_officer_id IS DISTINCT FROM OLD.assigned_officer_id OR NEW.region IS DISTINCT FROM OLD.region THEN
    DELETE FROM advisory_review_intents WHERE farmer_id=OLD.id;
 END IF;
 RETURN NEW;
END;
$farmer$;
CREATE TRIGGER advisory_review_farmer_change AFTER UPDATE ON farmers
 FOR EACH ROW EXECUTE FUNCTION clear_review_intents_on_farmer_change();

CREATE FUNCTION clear_review_intents_on_creator_change() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $creator$
BEGIN
 IF NEW.is_active IS DISTINCT FROM OLD.is_active OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.is_demo IS DISTINCT FROM OLD.is_demo OR NEW.role IS DISTINCT FROM OLD.role
    OR NEW.region IS DISTINCT FROM OLD.region OR NEW.is_system_admin IS DISTINCT FROM OLD.is_system_admin THEN
    DELETE FROM advisory_review_intents WHERE created_by=OLD.id;
 END IF;
 RETURN NEW;
END;
$creator$;
CREATE TRIGGER advisory_review_creator_change AFTER UPDATE ON users
 FOR EACH ROW EXECUTE FUNCTION clear_review_intents_on_creator_change();

CREATE FUNCTION clear_review_intents_on_message_change() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $message$
BEGIN
 IF NEW.content IS DISTINCT FROM OLD.content OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id THEN
    DELETE FROM advisory_review_intents WHERE message_id=OLD.id;
    UPDATE recommendation_reviews SET recommendation='[deleted]',disposition=NULL,review_provenance=NULL
      WHERE source_message_id=OLD.id;
 END IF;
 RETURN NEW;
END;
$message$;
CREATE TRIGGER advisory_review_message_change AFTER UPDATE ON chat_messages
 FOR EACH ROW EXECUTE FUNCTION clear_review_intents_on_message_change();

CREATE FUNCTION redact_review_provenance() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $redact$
BEGIN
 IF NEW.recommendation='[deleted]' THEN NEW.review_provenance=NULL; END IF;
 RETURN NEW;
END;
$redact$;
CREATE TRIGGER advisory_review_redaction BEFORE UPDATE OF recommendation ON recommendation_reviews
 FOR EACH ROW EXECUTE FUNCTION redact_review_provenance();
COMMIT;
