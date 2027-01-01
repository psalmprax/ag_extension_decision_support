-- Restore the five known missing relationships and six indexes on legacy deployments
-- that recorded 20260829140000 as applied without executing it. No orphan is deleted
-- or modified: a conflicting definition or orphan stops the transaction for review.
BEGIN;
SET LOCAL search_path = public, pg_catalog;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $$
DECLARE
    spec record;
    existing_fk pg_constraint%ROWTYPE;
    table_oid regclass;
    parent_oid regclass;
    column_num smallint;
    parent_num smallint;
    index_oid regclass;
BEGIN
    FOR spec IN SELECT * FROM (VALUES
        ('sms_history', 'sender_id', 'users'),
        ('sms_history', 'farmer_id', 'farmers'),
        ('outreach_messages', 'farmer_id', 'farmers'),
        ('transaction_submissions', 'verified_by', 'users'),
        ('shares', 'created_by', 'users')
    ) AS targets(child_table, child_column, parent_table)
    LOOP
        table_oid := format('public.%I', spec.child_table)::regclass;
        parent_oid := format('public.%I', spec.parent_table)::regclass;
        SELECT attnum INTO STRICT column_num FROM pg_attribute
          WHERE attrelid = table_oid AND attname = spec.child_column AND NOT attisdropped;
        SELECT attnum INTO STRICT parent_num FROM pg_attribute
          WHERE attrelid = parent_oid AND attname = 'id' AND NOT attisdropped;
        SELECT * INTO existing_fk FROM pg_constraint
          WHERE conrelid = table_oid AND conname = spec.child_table || '_' || spec.child_column || '_fkey';
        IF FOUND THEN
            IF existing_fk.contype <> 'f' OR NOT existing_fk.convalidated
                OR existing_fk.condeferrable OR existing_fk.confupdtype <> 'a'
                OR existing_fk.confdeltype <> 'n' OR existing_fk.confmatchtype <> 's'
                OR existing_fk.confrelid <> parent_oid
                OR existing_fk.conkey IS DISTINCT FROM ARRAY[column_num]
                OR existing_fk.confkey IS DISTINCT FROM ARRAY[parent_num] THEN
                RAISE EXCEPTION 'Unexpected relationship definition for %.%; manual reconciliation required',
                    spec.child_table, spec.child_column;
            END IF;
        ELSE
            -- Do not silently duplicate a differently named or conflicting FK.
            IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = table_oid
                AND contype = 'f' AND conkey = ARRAY[column_num]) THEN
                RAISE EXCEPTION 'Noncanonical foreign key for %.%; manual reconciliation required',
                    spec.child_table, spec.child_column;
            END IF;
            -- PostgreSQL validates all existing rows and rejects concurrent orphan writes.
            -- It rolls back the full migration on a violation.
            EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(id) ON DELETE SET NULL ON UPDATE NO ACTION',
                spec.child_table, spec.child_table || '_' || spec.child_column || '_fkey',
                spec.child_column, spec.parent_table);
        END IF;
    END LOOP;

    FOR spec IN SELECT * FROM (VALUES
        ('sms_history', 'sender_id'), ('sms_history', 'farmer_id'),
        ('outreach_messages', 'farmer_id'), ('transaction_submissions', 'verified_by'),
        ('shares', 'created_by'), ('soil_lab_results', 'field_id')
    ) AS targets(child_table, child_column)
    LOOP
        table_oid := format('public.%I', spec.child_table)::regclass;
        SELECT attnum INTO STRICT column_num FROM pg_attribute
          WHERE attrelid = table_oid AND attname = spec.child_column AND NOT attisdropped;
        index_oid := to_regclass(format('public.%I', spec.child_table || '_' || spec.child_column || '_idx'));
        IF index_oid IS NULL THEN
            EXECUTE format('CREATE INDEX %I ON public.%I (%I)',
                spec.child_table || '_' || spec.child_column || '_idx', spec.child_table, spec.child_column);
        ELSIF NOT EXISTS (
            SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                JOIN pg_am am ON am.oid = c.relam
            WHERE i.indexrelid = index_oid AND i.indrelid = table_oid
              AND i.indisvalid AND i.indisready AND NOT i.indisunique
              AND i.indnatts = 1 AND i.indnkeyatts = 1
              AND i.indkey::text = column_num::text AND i.indoption::text = '0'
              AND i.indpred IS NULL AND i.indexprs IS NULL AND am.amname = 'btree'
        ) THEN
            RAISE EXCEPTION 'Unexpected index definition for %.%; manual reconciliation required',
                spec.child_table, spec.child_column;
        END IF;
    END LOOP;
END $$;
COMMIT;
