BEGIN;
-- Allocate a database order before generation. Existing entries have order 0.
-- A standalone sequence is intentional: it must not be reset by cache erasure.
CREATE SEQUENCE shared_answer_publication_order_seq AS bigint CACHE 1 NO CYCLE;
ALTER TABLE shared_answer_cache ADD COLUMN publication_order bigint NOT NULL DEFAULT 0;
COMMIT;
