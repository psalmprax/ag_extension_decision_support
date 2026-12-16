BEGIN;
-- Avoid waiting indefinitely for a busy production table. Fail atomically.
SET LOCAL lock_timeout = '5s';
LOCK TABLE "soil_lab_results" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
    keeper pg_constraint%ROWTYPE;
    duplicate pg_constraint%ROWTYPE;
    farmer_fk pg_constraint%ROWTYPE;
BEGIN
    SELECT * INTO STRICT farmer_fk FROM pg_constraint
    WHERE conrelid = 'soil_lab_results'::regclass
      AND conname = 'soil_lab_results_farmer_fkey';

    IF farmer_fk.contype <> 'f' OR NOT farmer_fk.convalidated
       OR farmer_fk.condeferrable OR farmer_fk.confupdtype <> 'a'
       OR farmer_fk.confdeltype <> 'n' OR farmer_fk.confmatchtype <> 's'
       OR farmer_fk.confrelid <> 'farmers'::regclass
       OR farmer_fk.conkey IS DISTINCT FROM ARRAY[
         (SELECT attnum FROM pg_attribute WHERE attrelid = 'soil_lab_results'::regclass AND attname = 'farmer_id' AND NOT attisdropped)]
       OR farmer_fk.confkey IS DISTINCT FROM ARRAY[
         (SELECT attnum FROM pg_attribute WHERE attrelid = 'farmers'::regclass AND attname = 'id' AND NOT attisdropped)]
    THEN
        RAISE EXCEPTION 'Unexpected soil farmer constraint; reconcile manually';
    END IF;

    SELECT * INTO STRICT keeper FROM pg_constraint
    WHERE conrelid = 'soil_lab_results'::regclass
      AND conname = 'soil_lab_results_field_id_fkey';

    IF keeper.contype <> 'f' OR NOT keeper.convalidated
       OR keeper.condeferrable OR keeper.confupdtype <> 'a'
       OR keeper.confdeltype <> 'n' OR keeper.confmatchtype <> 's'
       OR keeper.confrelid <> 'fields'::regclass
       OR keeper.conkey IS DISTINCT FROM ARRAY[
         (SELECT attnum FROM pg_attribute WHERE attrelid = 'soil_lab_results'::regclass AND attname = 'field_id' AND NOT attisdropped)]
       OR keeper.confkey IS DISTINCT FROM ARRAY[
         (SELECT attnum FROM pg_attribute WHERE attrelid = 'fields'::regclass AND attname = 'id' AND NOT attisdropped)]
    THEN
        RAISE EXCEPTION 'Unexpected soil field constraint; reconcile manually';
    END IF;

    SELECT * INTO duplicate FROM pg_constraint
    WHERE conrelid = 'soil_lab_results'::regclass
      AND conname = 'soil_lab_results_field_fkey';
    IF FOUND THEN
        IF NOT duplicate.convalidated
           OR pg_get_constraintdef(duplicate.oid) IS DISTINCT FROM pg_get_constraintdef(keeper.oid)
        THEN
            RAISE EXCEPTION 'Soil field foreign keys are not equivalent; refusing removal';
        END IF;
        ALTER TABLE "soil_lab_results" DROP CONSTRAINT "soil_lab_results_field_fkey";
    END IF;
END $$;
COMMIT;
