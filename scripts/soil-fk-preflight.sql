-- Read-only preflight for 20270106090000_adopt_legacy_soil_farmer_key,
-- 20270106095000_adopt_legacy_soil_field_key and 20270106100000_reconcile_soil_foreign_keys,
-- which run in that order.
-- Each guard below is kept in sync with its migration by scripts/soil-fk-preflight.test.cjs.
-- Run with psql -X -v ON_ERROR_STOP=1 against the operator-confirmed database, before deploying.
-- This is point-in-time catalog evidence, not migration execution or approval.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = public, pg_catalog;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '5s';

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

    RAISE NOTICE 'Legacy soil farmer constraint found; migration will rename it';
END $$;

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

    RAISE NOTICE 'Legacy soil field constraint found; migration will rename it';
END $$;

DO $$
DECLARE
    keeper pg_constraint%ROWTYPE;
    duplicate pg_constraint%ROWTYPE;
    farmer_fk pg_constraint%ROWTYPE;
BEGIN
    SELECT * INTO STRICT farmer_fk FROM pg_constraint
    WHERE conrelid = 'soil_lab_results'::regclass
      AND conname = CASE WHEN EXISTS (SELECT 1 FROM pg_constraint
                                      WHERE conrelid = 'soil_lab_results'::regclass
                                        AND conname = 'soil_lab_results_farmer_fkey')
                         THEN 'soil_lab_results_farmer_fkey'
                         ELSE 'soil_lab_results_farmer_id_fkey' END;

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
      AND conname = CASE WHEN EXISTS (SELECT 1 FROM pg_constraint
                                      WHERE conrelid = 'soil_lab_results'::regclass
                                        AND conname = 'soil_lab_results_field_id_fkey')
                         THEN 'soil_lab_results_field_id_fkey'
                         ELSE 'soil_lab_results_field_fkey' END;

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
      AND conname = 'soil_lab_results_field_fkey'
      AND oid <> keeper.oid;
    IF FOUND THEN
        IF NOT duplicate.convalidated
           OR pg_get_constraintdef(duplicate.oid) IS DISTINCT FROM pg_get_constraintdef(keeper.oid)
        THEN
            RAISE EXCEPTION 'Soil field foreign keys are not equivalent; refusing removal';
        END IF;
        RAISE NOTICE 'Equivalent duplicate soil field constraint found; migration may remove it';
    END IF;
END $$;

SELECT current_database() AS database_name,
       current_setting('server_version') AS server_version,
       transaction_timestamp() AS checked_at,
       NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = 'soil_lab_results'::regclass
             AND conname = 'soil_lab_results_farmer_fkey'
       ) AS legacy_farmer_key_to_rename,
       EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = 'soil_lab_results'::regclass
             AND conname = 'soil_lab_results_farmer_fkey'
       ) AND EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = 'soil_lab_results'::regclass
             AND conname = 'soil_lab_results_farmer_id_fkey'
       ) AS second_farmer_key_present,
       NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = 'soil_lab_results'::regclass
             AND conname = 'soil_lab_results_field_id_fkey'
       ) AS legacy_field_key_to_rename,
       EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = 'soil_lab_results'::regclass
             AND conname = 'soil_lab_results_field_fkey'
       ) AND EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = 'soil_lab_results'::regclass
             AND conname = 'soil_lab_results_field_id_fkey'
       ) AS equivalent_duplicate_present,
       'soil_fk_preflight_passed' AS outcome;
ROLLBACK;
