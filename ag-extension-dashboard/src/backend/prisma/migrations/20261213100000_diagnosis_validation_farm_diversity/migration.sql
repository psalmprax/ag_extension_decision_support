-- A diagnosis may only be called tested when its class has sufficient examples
-- from genuinely distinct farms. Old aggregates cannot prove farm diversity and fail closed.
ALTER TABLE diagnosis_class_status
    ADD COLUMN IF NOT EXISTS distinct_farmers integer NOT NULL DEFAULT 0;

ALTER TABLE diagnosis_class_status
    ADD CONSTRAINT diagnosis_class_status_distinct_farmers_check
    CHECK (distinct_farmers >= 0);
