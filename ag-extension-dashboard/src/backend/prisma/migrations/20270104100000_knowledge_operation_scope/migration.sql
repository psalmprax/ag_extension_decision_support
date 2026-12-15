BEGIN;
-- Only new atomic operations carry scope. Legacy rows cannot be confirmed as
-- atomic operations. The marker contains no question or answer content.
ALTER TABLE knowledge_searches ADD COLUMN operation_scope jsonb;
COMMIT;
