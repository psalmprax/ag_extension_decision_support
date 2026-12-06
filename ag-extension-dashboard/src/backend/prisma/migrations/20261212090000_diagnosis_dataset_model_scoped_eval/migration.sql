ALTER TABLE diagnosis_eval_runs ADD COLUMN IF NOT EXISTS dataset_version char(64);

ALTER TABLE diagnosis_class_status ADD COLUMN IF NOT EXISTS model varchar(200);
ALTER TABLE diagnosis_class_status ADD COLUMN IF NOT EXISTS independent_units integer NOT NULL DEFAULT 0;

UPDATE diagnosis_class_status s
   SET model = r.model
  FROM diagnosis_eval_runs r
 WHERE r.id = s.run_id AND s.model IS NULL;
DELETE FROM diagnosis_class_status WHERE model IS NULL OR model NOT LIKE '%/%';

ALTER TABLE diagnosis_class_status ALTER COLUMN model SET NOT NULL;
ALTER TABLE diagnosis_class_status DROP CONSTRAINT IF EXISTS diagnosis_class_status_pkey;
ALTER TABLE diagnosis_class_status ADD CONSTRAINT diagnosis_class_status_pkey PRIMARY KEY (crop, label, model);
CREATE INDEX IF NOT EXISTS diagnosis_class_status_model_idx ON diagnosis_class_status(model, crop, label);


-- Store the actual model that answered each photo. This is necessary because provider
-- cascades can switch the model in the middle of one evaluation run.
ALTER TABLE diagnosis_eval_results ADD COLUMN IF NOT EXISTS model varchar(200);
CREATE INDEX IF NOT EXISTS diagnosis_eval_results_model_idx ON diagnosis_eval_results(model);
