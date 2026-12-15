BEGIN;
-- Content-free mutation receipt. A deleted workflow leaves a non-reusable key.
CREATE TABLE advisory_workflow_write_identities (
    created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE NO ACTION,
    request_key_hash varchar(64) NOT NULL CHECK (request_key_hash ~ '^[0-9a-f]{64}$'),
    request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    workflow_id uuid REFERENCES advisory_workflows(id) ON DELETE SET NULL ON UPDATE NO ACTION,
    workflow_version integer CHECK (workflow_version > 0),
    created_at timestamp(6) NOT NULL DEFAULT NOW(),
    CHECK (workflow_id IS NULL OR workflow_version IS NOT NULL),
    PRIMARY KEY (created_by, request_key_hash)
);
CREATE INDEX advisory_workflow_write_identities_workflow_idx
    ON advisory_workflow_write_identities (workflow_id);
COMMIT;
