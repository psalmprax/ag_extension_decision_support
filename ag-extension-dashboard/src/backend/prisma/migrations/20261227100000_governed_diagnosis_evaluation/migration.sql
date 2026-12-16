-- Frozen, rights-cleared evaluation membership. Legacy metrics are retained
-- for audit but are not evidence under this governance version.
BEGIN;
ALTER TABLE diagnosis_eval_runs ADD COLUMN manifest_hash CHAR(64)
    CHECK (manifest_hash IS NULL OR manifest_hash ~ '^[a-f0-9]{64}$');
ALTER TABLE diagnosis_eval_results ADD COLUMN actual_model VARCHAR(200);
CREATE TABLE diagnosis_eval_manifest (
    run_id UUID NOT NULL REFERENCES diagnosis_eval_runs(id) ON DELETE CASCADE ON UPDATE NO ACTION,
    asset_id UUID NOT NULL REFERENCES diagnosis_dataset_assets(id) ON DELETE CASCADE ON UPDATE NO ACTION,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    content_hash CHAR(64) NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
    crop VARCHAR(80) NOT NULL,
    label VARCHAR(160) NOT NULL,
    PRIMARY KEY (run_id, asset_id),
    UNIQUE (run_id, ordinal),
    UNIQUE (run_id, content_hash)
);
CREATE INDEX diagnosis_eval_manifest_asset_id_idx ON diagnosis_eval_manifest(asset_id);

CREATE FUNCTION guard_diagnosis_manifest_entry() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $manifest$
BEGIN
    IF TG_OP='UPDATE' THEN
        RAISE EXCEPTION 'Frozen evaluation membership cannot be rewritten' USING ERRCODE='55000';
    END IF;
    PERFORM 1 FROM diagnosis_eval_runs r WHERE r.id=NEW.run_id
      AND r.status='running' AND r.manifest_hash IS NULL FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Manifest already sealed or run unavailable' USING ERRCODE='55000';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM diagnosis_eligible_evaluation_assets e
        WHERE e.asset_id=NEW.asset_id AND e.content_hash=NEW.content_hash
          AND e.crop=NEW.crop AND e.label=NEW.label) THEN
        RAISE EXCEPTION 'Asset not eligible for frozen evaluation' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$manifest$;
CREATE TRIGGER diagnosis_manifest_entry_guard BEFORE INSERT OR UPDATE ON diagnosis_eval_manifest
    FOR EACH ROW EXECUTE FUNCTION guard_diagnosis_manifest_entry();

CREATE FUNCTION guard_diagnosis_run_seal() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $seal$
BEGIN
    IF OLD.manifest_hash IS NOT NULL AND
       (NEW.manifest_hash IS DISTINCT FROM OLD.manifest_hash OR NEW.total IS DISTINCT FROM OLD.total) THEN
        RAISE EXCEPTION 'Frozen evaluation manifest seal cannot be rewritten' USING ERRCODE='55000';
    END IF;
    IF OLD.manifest_hash IS NULL AND NEW.manifest_hash IS NOT NULL AND
       (NEW.status<>'running' OR NEW.total<=0 OR
        NEW.total <> (SELECT COUNT(*) FROM diagnosis_eval_manifest m WHERE m.run_id=NEW.id)) THEN
        RAISE EXCEPTION 'Cannot seal incomplete manifest' USING ERRCODE='23514';
    END IF;
    IF OLD.manifest_hash IS NOT NULL AND OLD.status<>'running' AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'Finished governed evaluation is immutable' USING ERRCODE='55000';
    END IF;
    RETURN NEW;
END;
$seal$;
CREATE TRIGGER diagnosis_run_seal_guard BEFORE UPDATE ON diagnosis_eval_runs
    FOR EACH ROW EXECUTE FUNCTION guard_diagnosis_run_seal();

CREATE FUNCTION guard_governed_diagnosis_result() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $result$
DECLARE sealed CHAR(64); run_status TEXT;
BEGIN
    SELECT r.manifest_hash,r.status INTO sealed,run_status FROM diagnosis_eval_runs r
      WHERE r.id=NEW.run_id FOR UPDATE;
    IF sealed IS NOT NULL THEN
        IF TG_OP='UPDATE' OR run_status<>'running' THEN
            RAISE EXCEPTION 'Governed result cannot be rewritten' USING ERRCODE='55000';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM diagnosis_eval_manifest m
            JOIN diagnosis_eligible_evaluation_assets e ON e.asset_id=m.asset_id
             AND e.content_hash=m.content_hash AND e.crop=m.crop AND e.label=m.label
            WHERE m.run_id=NEW.run_id AND e.image_id=NEW.image_id) THEN
            RAISE EXCEPTION 'Result not in currently eligible manifest' USING ERRCODE='23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$result$;
CREATE TRIGGER governed_diagnosis_result_guard BEFORE INSERT OR UPDATE ON diagnosis_eval_results
    FOR EACH ROW EXECUTE FUNCTION guard_governed_diagnosis_result();

-- Require the entire frozen set, not just the surviving successful responses.
-- Any revoked/erased/changed asset invalidates the complete run; never shrink
-- the denominator silently. Mixed or unknown model runs vouch for no model.
CREATE VIEW diagnosis_valid_governed_runs AS
SELECT r.id, r.model, r.finished_at, r.manifest_hash
FROM diagnosis_eval_runs r
WHERE r.status='finished' AND r.manifest_hash IS NOT NULL
  AND r.total>0 AND r.done=r.total AND r.model LIKE '%/%'
  AND r.model NOT LIKE 'unknown provider/%'
  AND r.total=(SELECT COUNT(*) FROM diagnosis_eval_manifest m WHERE m.run_id=r.id)
  AND r.total=(SELECT COUNT(*) FROM diagnosis_eval_manifest m
      JOIN diagnosis_eligible_evaluation_assets e ON e.asset_id=m.asset_id
        AND e.content_hash=m.content_hash AND e.crop=m.crop AND e.label=m.label
      JOIN diagnosis_eval_results z ON z.run_id=m.run_id AND z.image_id=e.image_id
      WHERE m.run_id=r.id AND z.actual_model=r.model)
  AND r.total=(SELECT COUNT(*) FROM diagnosis_eval_results z WHERE z.run_id=r.id);

-- A farm counts as a successful independent cluster only if every one of
-- its photos in that class was correct. Public/partner records without a
-- known farm do not create independent farm units.
CREATE VIEW diagnosis_governed_class_status AS
WITH samples AS (
    SELECT r.id AS run_id,r.model,r.finished_at,m.crop,m.label,e.farmer_id,z.correct
    FROM diagnosis_valid_governed_runs r
    JOIN diagnosis_eval_manifest m ON m.run_id=r.id
    JOIN diagnosis_eligible_evaluation_assets e ON e.asset_id=m.asset_id
    JOIN diagnosis_eval_results z ON z.run_id=r.id AND z.image_id=e.image_id
), farm_results AS (
    SELECT run_id,crop,label,farmer_id,BOOL_AND(correct) AS all_correct
      FROM samples WHERE farmer_id IS NOT NULL
     GROUP BY run_id,crop,label,farmer_id
), farms AS (
    SELECT run_id,crop,label,COUNT(*)::int AS distinct_farmers,
           COUNT(*) FILTER (WHERE all_correct)::int AS correct_farms
      FROM farm_results GROUP BY run_id,crop,label
), photo_results AS (
    SELECT run_id,model,finished_at,crop,label,COUNT(*)::int AS samples,
           COUNT(*) FILTER (WHERE correct)::int AS correct
      FROM samples GROUP BY run_id,model,finished_at,crop,label
)
SELECT s.*,COALESCE(f.distinct_farmers,0) AS distinct_farmers,
    COALESCE(f.correct_farms,0) AS correct_farms
FROM photo_results s LEFT JOIN farms f USING (run_id,crop,label);
COMMIT;
