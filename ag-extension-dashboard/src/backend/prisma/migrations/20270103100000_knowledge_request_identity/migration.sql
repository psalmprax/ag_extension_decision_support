BEGIN;
-- Retain no question, candidate, answer, payload hash, tenant or farmer data.
CREATE TABLE knowledge_request_identities (
    created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE NO ACTION,
    request_key_hash varchar(64) NOT NULL CHECK (request_key_hash ~ '^[0-9a-f]{64}$'),
    created_at timestamp(6) NOT NULL DEFAULT NOW(),
    PRIMARY KEY (created_by, request_key_hash)
);
COMMIT;
