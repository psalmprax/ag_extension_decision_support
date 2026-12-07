-- Versioned, auditable registry for source-product licensing and permissible uses.
-- A downloadable or publicly viewable source is not automatically licensed for commercial use.
CREATE TABLE data_source_policies (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id varchar(80) NOT NULL,
    source_name varchar(200) NOT NULL,
    product_version varchar(120) NOT NULL,
    licence varchar(160) NOT NULL,
    licence_url text NOT NULL,
    source_url text NOT NULL,
    publisher_permission_reference text NOT NULL,
    rights_verified boolean NOT NULL DEFAULT false,
    permitted_uses jsonb NOT NULL DEFAULT '[]'::jsonb,
    attribution text NOT NULL,
    restrictions jsonb NOT NULL DEFAULT '[]'::jsonb,
    maximum_decision_scale varchar(20) NOT NULL DEFAULT 'research_only',
    review_notes varchar(2000) NOT NULL,
    reviewed_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
    reviewed_at timestamp(6) NOT NULL DEFAULT now(),
    expires_at timestamp(6),
    status varchar(20) NOT NULL DEFAULT 'active',
    created_at timestamp(6) NOT NULL DEFAULT now(),
    CONSTRAINT data_source_policies_version_unique UNIQUE (source_id, product_version),
    CONSTRAINT data_source_policies_status_check CHECK (status IN ('active', 'superseded', 'revoked')),
    CONSTRAINT data_source_policies_scale_check CHECK (maximum_decision_scale IN ('farm', 'regional', 'national', 'research_only')),
    CONSTRAINT data_source_policies_uses_array_check CHECK (jsonb_typeof(permitted_uses) = 'array'),
    CONSTRAINT data_source_policies_restrictions_array_check CHECK (jsonb_typeof(restrictions) = 'array'),
    CONSTRAINT data_source_policies_review_notes_check CHECK (length(btrim(review_notes)) >= 20),
    CONSTRAINT data_source_policies_review_expiry_check CHECK (expires_at IS NULL OR expires_at > reviewed_at)
);
CREATE INDEX data_source_policies_active_lookup_idx
    ON data_source_policies(source_id, reviewed_at DESC);
CREATE UNIQUE INDEX data_source_policies_one_active_per_source_idx
    ON data_source_policies(source_id)
    WHERE status = 'active';
CREATE INDEX data_source_policies_reviewed_by_idx
    ON data_source_policies(reviewed_by, reviewed_at DESC);

-- Core licence facts are immutable once written. Only status may change to revoke/supersede.
CREATE OR REPLACE FUNCTION prevent_data_source_policy_rewrite()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'data_source_policies is append-only; revoke or supersede instead of deleting' USING ERRCODE = '55000';
    END IF;
    IF NEW.source_id IS DISTINCT FROM OLD.source_id
       OR NEW.source_name IS DISTINCT FROM OLD.source_name
       OR NEW.product_version IS DISTINCT FROM OLD.product_version
       OR NEW.licence IS DISTINCT FROM OLD.licence
       OR NEW.licence_url IS DISTINCT FROM OLD.licence_url
       OR NEW.source_url IS DISTINCT FROM OLD.source_url
       OR NEW.publisher_permission_reference IS DISTINCT FROM OLD.publisher_permission_reference
       OR NEW.rights_verified IS DISTINCT FROM OLD.rights_verified
       OR NEW.permitted_uses IS DISTINCT FROM OLD.permitted_uses
       OR NEW.attribution IS DISTINCT FROM OLD.attribution
       OR NEW.restrictions IS DISTINCT FROM OLD.restrictions
       OR NEW.maximum_decision_scale IS DISTINCT FROM OLD.maximum_decision_scale
       OR NEW.review_notes IS DISTINCT FROM OLD.review_notes
       OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
       OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'data_source_policies is append-only; create a new version instead' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER data_source_policies_immutable
BEFORE UPDATE ON data_source_policies
FOR EACH ROW EXECUTE FUNCTION prevent_data_source_policy_rewrite();
CREATE TRIGGER data_source_policies_no_delete
BEFORE DELETE ON data_source_policies
FOR EACH ROW EXECUTE FUNCTION prevent_data_source_policy_rewrite();
CREATE TRIGGER data_source_policies_no_truncate
BEFORE TRUNCATE ON data_source_policies
FOR EACH STATEMENT EXECUTE FUNCTION prevent_decision_event_truncate();
