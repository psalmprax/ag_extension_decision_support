-- Databases where 20260824210000 made soil_lab_results but 20260829140000 was recorded as applied
-- without running (production) have the field key only under the name 20260824210000 gave it,
-- soil_lab_results_field_fkey. 20270106100000_reconcile_soil_foreign_keys keeps
-- soil_lab_results_field_id_fkey and removes an equivalent soil_lab_results_field_fkey, so on those
-- databases it fails for want of the key it keeps. Rename the field key, and only when it is exactly
-- the key that migration keeps; refuse anything else. Databases that already have
-- soil_lab_results_field_id_fkey are left unchanged.
-- The field key check is kept identical to the reconcile migration's by scripts/soil-fk-preflight.test.cjs.
BEGIN;
-- Avoid waiting indefinitely for a busy production table. Fail atomically.
SET LOCAL lock_timeout = '5s';
LOCK TABLE "soil_lab_results" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
    keeper pg_constraint%ROWTYPE;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint
               WHERE conrelid = 'soil_lab_results'::regclass
                 AND conname = 'soil_lab_results_field_id_fkey') THEN
        RETURN;
    END IF;

    SELECT * INTO keeper FROM pg_constraint
    WHERE conrelid = 'soil_lab_results'::regclass
      AND conname = 'soil_lab_results_field_fkey';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No soil field constraint; reconcile manually';
    END IF;

    IF keeper.contype <> 'f' OR NOT keeper.convalidated
       OR keeper.condeferrable OR keeper.confupdtype <> 'a'
       OR keeper.confdeltype <> 'n' OR keeper.confmatchtype <> 's'
       OR keeper.confrelid <> 'fields'::regclass
       OR keeper.conkey IS DISTINCT FROM ARRAY[
         (SELECT attnum FROM pg_attribute WHERE attrelid = 'soil_lab_results'::regclass AND attname = 'field_id' AND NOT attisdropped)]
       OR keeper.confkey IS DISTINCT FROM ARRAY[
         (SELECT attnum FROM pg_attribute WHERE attrelid = 'fields'::regclass AND attname = 'id' AND NOT attisdropped)]
    THEN
        RAISE EXCEPTION 'Unexpected legacy soil field constraint; reconcile manually';
    END IF;

    ALTER TABLE "soil_lab_results" RENAME CONSTRAINT "soil_lab_results_field_fkey" TO "soil_lab_results_field_id_fkey";
END $$;
COMMIT;
