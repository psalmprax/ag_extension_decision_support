BEGIN;
ALTER TABLE advisory_review_intents ADD COLUMN recovery_generation integer NOT NULL DEFAULT 0
  CHECK (recovery_generation BETWEEN 0 AND 3);
COMMIT;
