-- Databases whose soil_lab_results table was made by the old start-up code (CREATE TABLE IF NOT
-- EXISTS with inline REFERENCES, removed in b8d516be) have the farmer key under Postgres's default
-- name, soil_lab_results_farmer_id_fkey, and never ran the CREATE TABLE in 20260824210000 that names
-- it soil_lab_results_farmer_fkey. 20270106100000_reconcile_soil_foreign_keys looks the key up by the
-- migration name, so on those databases it failed. Rename the old key, and only when it is exactly
-- the key that migration accepts; refuse anything else. Databases built by the migrations already
-- have the migration name and are left unchanged.
-- The farmer key check is kept identical to the reconcile migration's by scripts/soil-fk-preflight.test.cjs.
BEGIN;
-- Avoid waiting indefinitely for a busy production table. Fail atomically.
SET LOCAL lock_timeout = '5s';
LOCK TABLE "soil_lab_results" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
    farmer_fk pg_constraint%ROWTYPE;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint
               WHERE conrelid = 'soil_lab_results'::regclass
                 AND conname = 'soil_lab_results_farmer_fkey') THEN
        RETURN;
    END IF;

    SELECT * INTO farmer_fk FROM pg_constraint
    WHERE conrelid = 'soil_lab_results'::regclass
      AND conname = 'soil_lab_results_farmer_id_fkey';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No soil farmer constraint; reconcile manually';
    END IF;

    IF farmer_fk.contype <> 'f' OR NOT farmer_fk.convalidated
       OR farmer_fk.condeferrable OR farmer_fk.confupdtype <> 'a'
       OR farmer_fk.confdeltype <> 'n' OR farmer_fk.confmatchtype <> 's'
       OR farmer_fk.confrelid <> 'farmers'::regclass
       OR farmer_fk.conkey IS DISTINCT FROM ARRAY[
         (SELECT attnum FROM pg_attribute WHERE attrelid = 'soil_lab_results'::regclass AND attname = 'farmer_id' AND NOT attisdropped)]
       OR farmer_fk.confkey IS DISTINCT FROM ARRAY[
         (SELECT attnum FROM pg_attribute WHERE attrelid = 'farmers'::regclass AND attname = 'id' AND NOT attisdropped)]
    THEN
        RAISE EXCEPTION 'Unexpected legacy soil farmer constraint; reconcile manually';
    END IF;

    ALTER TABLE "soil_lab_results" RENAME CONSTRAINT "soil_lab_results_farmer_id_fkey" TO "soil_lab_results_farmer_fkey";
END $$;
COMMIT;
