BEGIN;
ALTER TABLE recommendation_reviews
  ADD COLUMN request_key_hash varchar(64),
  ADD COLUMN request_payload_hash varchar(64),
  ADD CONSTRAINT recommendation_reviews_request_hash_pair CHECK (
    (request_key_hash IS NULL AND request_payload_hash IS NULL) OR
    (request_key_hash IS NOT NULL AND request_payload_hash IS NOT NULL AND
     request_key_hash ~ '^[0-9a-f]{64}$' AND request_payload_hash ~ '^[0-9a-f]{64}$')
  );
CREATE UNIQUE INDEX recommendation_reviews_request_identity_key ON recommendation_reviews(created_by,request_key_hash);
COMMIT;
