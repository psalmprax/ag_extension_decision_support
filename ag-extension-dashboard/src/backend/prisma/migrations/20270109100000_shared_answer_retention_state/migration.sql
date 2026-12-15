BEGIN;
-- Persist one global maintenance cadence in the database; no user data.
CREATE TABLE shared_answer_retention_state (
    id integer PRIMARY KEY CHECK (id = 1),
    next_run_at timestamptz(6) NOT NULL
);
INSERT INTO shared_answer_retention_state (id, next_run_at)
VALUES (1, TIMESTAMPTZ '1970-01-01 00:00:00+00');
COMMIT;
