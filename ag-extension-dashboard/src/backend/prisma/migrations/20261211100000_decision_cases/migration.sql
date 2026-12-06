-- Longitudinal decision cases reuse existing farmer, field, diagnosis, review, visit
-- and outcome records rather than creating a parallel farm graph.
CREATE TABLE decision_cases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
    farmer_id uuid NOT NULL REFERENCES farmers(id) ON DELETE CASCADE ON UPDATE NO ACTION,
    field_id uuid REFERENCES fields(id) ON DELETE SET NULL ON UPDATE NO ACTION,
    district varchar(100),
    crop varchar(100) NOT NULL,
    problem varchar(500) NOT NULL,
    status varchar(20) NOT NULL DEFAULT 'open',
    outcome_grade smallint,
    outcome_visit_id uuid,
    abandoned_reason varchar(300),
    opened_by uuid REFERENCES users(id) ON DELETE SET NULL,
    opened_at timestamp(6) NOT NULL DEFAULT now(),
    closed_at timestamp(6),
    CONSTRAINT decision_cases_status_check CHECK (status IN ('open', 'advised', 'acted', 'closed', 'abandoned')),
    CONSTRAINT decision_cases_outcome_grade_check CHECK (outcome_grade IS NULL OR outcome_grade BETWEEN 1 AND 4),
    CONSTRAINT decision_cases_closed_at_check CHECK ((status IN ('closed', 'abandoned')) = (closed_at IS NOT NULL)),
    CONSTRAINT decision_cases_closed_grade_check CHECK (status <> 'closed' OR outcome_grade IS NOT NULL),
    CONSTRAINT decision_cases_abandoned_reason_check
      CHECK (status <> 'abandoned' OR (abandoned_reason IS NOT NULL AND length(btrim(abandoned_reason)) > 0))
);
CREATE INDEX decision_cases_farmer_status_idx ON decision_cases(farmer_id, status);
CREATE INDEX decision_cases_tenant_opened_idx ON decision_cases(tenant_id, opened_at);
CREATE INDEX decision_cases_district_opened_idx ON decision_cases(district, opened_at);
CREATE INDEX decision_cases_field_idx ON decision_cases(field_id);

CREATE TABLE decision_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id uuid NOT NULL REFERENCES decision_cases(id) ON DELETE CASCADE ON UPDATE NO ACTION,
    seq integer NOT NULL CHECK (seq >= 1),
    kind varchar(30) NOT NULL,
    ref_table varchar(60),
    ref_id uuid,
    detail jsonb,
    actor_key uuid,
    actor_role varchar(50),
    summary varchar(500) NOT NULL,
    created_at timestamp(6) NOT NULL,
    prev_hash char(64),
    entry_hash char(64) NOT NULL,
    CONSTRAINT decision_events_kind_check
      CHECK (kind IN ('opened', 'observation', 'diagnosis', 'advice', 'review', 'visit', 'follow_up', 'outcome', 'note', 'closed', 'abandoned')),
    CONSTRAINT decision_events_ref_pair_check CHECK ((ref_table IS NULL) = (ref_id IS NULL)),
    CONSTRAINT decision_events_ref_table_check
      CHECK (ref_table IS NULL OR ref_table IN ('diagnosis_events', 'recommendation_reviews', 'visits', 'recommendation_outcomes', 'advice_followups')),
    CONSTRAINT decision_events_first_hash_check CHECK ((seq = 1) = (prev_hash IS NULL)),
    CONSTRAINT decision_events_case_seq_unique UNIQUE (case_id, seq),
    CONSTRAINT decision_events_case_ref_unique UNIQUE (case_id, ref_table, ref_id)
);
CREATE INDEX decision_events_ref_idx ON decision_events(ref_table, ref_id);
CREATE INDEX decision_events_case_created_idx ON decision_events(case_id, created_at);

-- Deletion proof is intentionally content-free and survives parent deletion.
CREATE TABLE decision_case_deletions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id uuid NOT NULL,
    deleted_at timestamp(6) NOT NULL DEFAULT now(),
    transaction_id bigint NOT NULL,
    database_role varchar(120) NOT NULL,
    reason varchar(80)
);
CREATE INDEX decision_case_deletions_case_idx ON decision_case_deletions(case_id);
CREATE INDEX decision_case_deletions_tx_idx ON decision_case_deletions(transaction_id);

CREATE OR REPLACE FUNCTION prevent_decision_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'decision_events is append-only' USING ERRCODE = '55000';
    END IF;
    IF TG_OP = 'DELETE' THEN
        IF EXISTS (SELECT 1 FROM decision_cases WHERE id = OLD.case_id) THEN
            RAISE EXCEPTION 'decision_events may only be removed by deleting the parent case' USING ERRCODE = '55000';
        END IF;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$;
CREATE TRIGGER decision_events_no_update_or_delete
BEFORE UPDATE OR DELETE ON decision_events
FOR EACH ROW EXECUTE FUNCTION prevent_decision_event_mutation();

CREATE OR REPLACE FUNCTION prevent_decision_event_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'decision_events may not be truncated' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER decision_events_no_truncate
BEFORE TRUNCATE ON decision_events
FOR EACH STATEMENT EXECUTE FUNCTION prevent_decision_event_truncate();

CREATE OR REPLACE FUNCTION record_decision_case_deletion()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO decision_case_deletions (case_id, deleted_at, transaction_id, database_role, reason)
    VALUES (OLD.id, now(), txid_current(), session_user,
            NULLIF(current_setting('app.case_deletion_reason', true), ''));
    RETURN OLD;
END;
$$;
CREATE TRIGGER decision_cases_deletion_tombstone
AFTER DELETE ON decision_cases
FOR EACH ROW EXECUTE FUNCTION record_decision_case_deletion();

CREATE OR REPLACE FUNCTION prevent_decision_case_deletion_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'decision_case_deletions is append-only' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER decision_case_deletions_no_update_or_delete
BEFORE UPDATE OR DELETE ON decision_case_deletions
FOR EACH ROW EXECUTE FUNCTION prevent_decision_case_deletion_mutation();

CREATE OR REPLACE FUNCTION prevent_decision_case_deletion_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'decision_case_deletions may not be truncated' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER decision_case_deletions_no_truncate
BEFORE TRUNCATE ON decision_case_deletions
FOR EACH STATEMENT EXECUTE FUNCTION prevent_decision_case_deletion_truncate();
