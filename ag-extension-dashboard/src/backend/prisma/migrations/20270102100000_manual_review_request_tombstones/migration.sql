BEGIN;
-- Retain only the request-key digest and originating account, not the advice,
-- payload hash, farmer identity or response. Account deletion cascades.
CREATE TABLE manual_review_request_identities (
    created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_key_hash varchar(64) NOT NULL CHECK (request_key_hash ~ '^[0-9a-f]{64}$'),
    created_at timestamp(6) NOT NULL DEFAULT NOW(),
    PRIMARY KEY (created_by,request_key_hash)
);
-- Serialize the backfill with review mutations. Drain old application writers
-- during rollout; they do not participate in the new reservation protocol.
LOCK TABLE recommendation_reviews IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO manual_review_request_identities(created_by,request_key_hash,created_at)
SELECT created_by,request_key_hash,created_at FROM recommendation_reviews
WHERE request_key_hash IS NOT NULL;
COMMIT;
