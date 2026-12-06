-- Governed external data, decision cases and explicit image-dataset rights.
CREATE TABLE IF NOT EXISTS data_source_registry (
  source_key varchar(100) PRIMARY KEY,
  provider varchar(120) NOT NULL,
  name varchar(200) NOT NULL,
  url text NOT NULL,
  access_type varchar(30) NOT NULL CHECK (access_type IN ('api','download','catalogue','partner','field')),
  license_name varchar(200), license_url text, attribution_text text,
  commercial_use_allowed boolean, model_training_allowed boolean, redistribution_allowed boolean,
  license_review_status varchar(30) NOT NULL DEFAULT 'review_required'
    CHECK (license_review_status IN ('review_required','approved','restricted','blocked')),
  license_reviewed_at timestamp(6),
  license_reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  review_notes text, enabled boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (license_review_status <> 'approved' OR
    (commercial_use_allowed IS NOT NULL AND model_training_allowed IS NOT NULL AND redistribution_allowed IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS data_source_license_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_key varchar(100) NOT NULL REFERENCES data_source_registry(source_key) ON DELETE CASCADE,
  reviewer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  license_name varchar(200), license_url text,
  license_review_status varchar(30) NOT NULL CHECK (license_review_status IN ('approved','restricted','blocked','review_required')),
  commercial_use_allowed boolean, model_training_allowed boolean, redistribution_allowed boolean,
  attribution_text text, decision_note text NOT NULL, reviewed_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS data_source_license_reviews_source_idx ON data_source_license_reviews(source_key, reviewed_at DESC);

CREATE TABLE IF NOT EXISTS data_ingestion_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_key varchar(100) NOT NULL REFERENCES data_source_registry(source_key) ON DELETE RESTRICT,
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  status varchar(20) NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed','partial')),
  request_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_version varchar(120),
  records_received integer NOT NULL DEFAULT 0 CHECK (records_received >= 0),
  records_stored integer NOT NULL DEFAULT 0 CHECK (records_stored >= 0),
  records_rejected integer NOT NULL DEFAULT 0 CHECK (records_rejected >= 0),
  error_summary text, started_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, finished_at timestamp(6)
);
CREATE INDEX IF NOT EXISTS data_ingestion_runs_source_started_idx ON data_ingestion_runs(source_key, started_at DESC);

CREATE TABLE IF NOT EXISTS agricultural_data_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  record_key char(64) NOT NULL UNIQUE,
  source_key varchar(100) NOT NULL REFERENCES data_source_registry(source_key) ON DELETE RESTRICT,
  ingestion_run_id uuid REFERENCES data_ingestion_runs(id) ON DELETE SET NULL,
  data_kind varchar(60) NOT NULL,
  country varchar(100), region varchar(120), crop varchar(100),
  latitude double precision, longitude double precision, observed_at timestamp(6),
  period_start date, period_end date,
  data_status varchar(20) NOT NULL CHECK (data_status IN ('measured','modelled','estimated','reported')),
  payload jsonb NOT NULL, license_snapshot jsonb NOT NULL,
  grounding_allowed boolean NOT NULL DEFAULT false, ingested_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((latitude IS NULL AND longitude IS NULL) OR
    (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)),
  CHECK (period_start IS NULL OR period_end IS NULL OR period_start <= period_end)
);
CREATE INDEX IF NOT EXISTS agricultural_data_lookup_idx ON agricultural_data_records(source_key, data_kind, country, observed_at DESC);
CREATE INDEX IF NOT EXISTS agricultural_data_location_idx ON agricultural_data_records(latitude, longitude);
CREATE INDEX IF NOT EXISTS agricultural_data_crop_idx ON agricultural_data_records(crop, observed_at DESC);

CREATE TABLE IF NOT EXISTS decision_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
  farmer_id uuid NOT NULL REFERENCES farmers(id) ON DELETE CASCADE ON UPDATE NO ACTION,
  field_id uuid REFERENCES fields(id) ON DELETE SET NULL,
  district varchar(100), crop varchar(100) NOT NULL, problem varchar(500) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','advised','acted','closed','abandoned')),
  outcome_grade smallint CHECK (outcome_grade BETWEEN 1 AND 4),
  outcome_visit_id uuid, abandoned_reason varchar(300),
  opened_by uuid REFERENCES users(id) ON DELETE SET NULL,
  opened_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, closed_at timestamp(6),
  CHECK ((status IN ('closed','abandoned')) = (closed_at IS NOT NULL)),
  CHECK (status <> 'closed' OR outcome_grade IS NOT NULL),
  CHECK (status <> 'abandoned' OR abandoned_reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS decision_cases_farmer_status_idx ON decision_cases(farmer_id, status);
CREATE INDEX IF NOT EXISTS decision_cases_tenant_opened_idx ON decision_cases(tenant_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS decision_cases_district_opened_idx ON decision_cases(district, opened_at DESC);

CREATE TABLE IF NOT EXISTS decision_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES decision_cases(id) ON DELETE CASCADE ON UPDATE NO ACTION,
  seq integer NOT NULL CHECK (seq >= 1),
  kind varchar(30) NOT NULL CHECK (kind IN ('opened','observation','diagnosis','advice','review','visit','follow_up','action','outcome','note','abandoned')),
  ref_table varchar(60), ref_id uuid, detail jsonb,
  actor_key uuid, actor_role varchar(50), summary varchar(500) NOT NULL,
  created_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  prev_hash char(64), entry_hash char(64) NOT NULL,
  CHECK ((ref_table IS NULL) = (ref_id IS NULL)),
  CHECK (ref_table IS NULL OR ref_table IN ('diagnosis_events','recommendation_reviews','visits','recommendation_outcomes','advice_followups')),
  CHECK ((seq = 1) = (prev_hash IS NULL)),
  UNIQUE(case_id, seq), UNIQUE(case_id, ref_table, ref_id)
);
CREATE INDEX IF NOT EXISTS decision_events_ref_idx ON decision_events(ref_table, ref_id);
CREATE INDEX IF NOT EXISTS decision_events_case_created_idx ON decision_events(case_id, created_at);

CREATE TABLE IF NOT EXISTS decision_case_deletions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deleted_case_id uuid NOT NULL, deleted_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  transaction_id bigint NOT NULL, database_role text NOT NULL, reason text NOT NULL
);
CREATE INDEX IF NOT EXISTS decision_case_deletions_case_idx ON decision_case_deletions(deleted_case_id);

CREATE OR REPLACE FUNCTION prevent_decision_event_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'decision events are append-only' USING ERRCODE = '55000'; END IF;
  IF EXISTS (SELECT 1 FROM decision_cases WHERE id = OLD.case_id) THEN
    RAISE EXCEPTION 'decision events may only be removed by deleting their parent case' USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END; $$;
DROP TRIGGER IF EXISTS decision_events_immutable ON decision_events;
CREATE TRIGGER decision_events_immutable BEFORE UPDATE OR DELETE ON decision_events
  FOR EACH ROW EXECUTE FUNCTION prevent_decision_event_mutation();

CREATE OR REPLACE FUNCTION prevent_decision_event_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'append-only agricultural records cannot be truncated' USING ERRCODE = '55000'; END; $$;
DROP TRIGGER IF EXISTS decision_events_no_truncate ON decision_events;
CREATE TRIGGER decision_events_no_truncate BEFORE TRUNCATE ON decision_events
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_decision_event_truncate();

CREATE OR REPLACE FUNCTION record_decision_case_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO decision_case_deletions(deleted_case_id, transaction_id, database_role, reason)
  VALUES (OLD.id, txid_current(), session_user,
    COALESCE(NULLIF(current_setting('app.case_deletion_reason', true), ''), 'case_or_farmer_cascade'));
  RETURN OLD;
END; $$;
DROP TRIGGER IF EXISTS decision_cases_deletion_record ON decision_cases;
CREATE TRIGGER decision_cases_deletion_record AFTER DELETE ON decision_cases
  FOR EACH ROW EXECUTE FUNCTION record_decision_case_deletion();

CREATE OR REPLACE FUNCTION prevent_decision_case_deletion_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'decision case deletion records are append-only' USING ERRCODE = '55000'; END; $$;
DROP TRIGGER IF EXISTS decision_case_deletions_immutable ON decision_case_deletions;
CREATE TRIGGER decision_case_deletions_immutable BEFORE UPDATE OR DELETE ON decision_case_deletions
  FOR EACH ROW EXECUTE FUNCTION prevent_decision_case_deletion_mutation();
DROP TRIGGER IF EXISTS decision_case_deletions_no_truncate ON decision_case_deletions;
CREATE TRIGGER decision_case_deletions_no_truncate BEFORE TRUNCATE ON decision_case_deletions
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_decision_event_truncate();

CREATE TABLE IF NOT EXISTS diagnosis_dataset_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagnosis_test_image_id uuid NOT NULL UNIQUE REFERENCES diagnosis_test_images(id) ON DELETE CASCADE,
  dataset_key varchar(120) NOT NULL,
  source_type varchar(30) NOT NULL CHECK (source_type IN ('field_collected','public_dataset','partner_provided')),
  license_name varchar(200) NOT NULL, license_url text, attribution_text text,
  commercial_use_allowed boolean NOT NULL, evaluation_allowed boolean NOT NULL,
  model_training_allowed boolean NOT NULL, redistribution_allowed boolean NOT NULL,
  consent_status varchar(20) NOT NULL CHECK (consent_status IN ('granted','not_required','withdrawn','unknown')),
  consent_reference varchar(200), country varchar(100), region varchar(120),
  latitude double precision, longitude double precision, captured_at timestamp(6),
  growth_stage varchar(100), device_type varchar(100),
  split varchar(20) NOT NULL DEFAULT 'unassigned' CHECK (split IN ('train','validation','test','unassigned')),
  review_status varchar(20) NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending','approved','rejected')),
  submitted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL, review_note text, reviewed_at timestamp(6),
  created_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((latitude IS NULL AND longitude IS NULL) OR
    (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)),
  CHECK (review_status <> 'approved' OR
    (commercial_use_allowed AND (evaluation_allowed OR model_training_allowed)
     AND consent_status IN ('granted','not_required')
     AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  CHECK (review_status <> 'approved' OR submitted_by IS DISTINCT FROM reviewed_by)
);
CREATE INDEX IF NOT EXISTS diagnosis_dataset_assets_status_idx ON diagnosis_dataset_assets(review_status, split);
CREATE INDEX IF NOT EXISTS diagnosis_dataset_assets_country_idx ON diagnosis_dataset_assets(country);

CREATE TABLE IF NOT EXISTS diagnosis_dataset_annotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  diagnosis_test_image_id uuid NOT NULL REFERENCES diagnosis_test_images(id) ON DELETE CASCADE,
  label varchar(160) NOT NULL, taxonomy_code varchar(120),
  method varchar(30) NOT NULL CHECK (method IN ('officer_confirmed','agronomist_reviewed','lab_confirmed')),
  reviewer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reviewer_qualification varchar(200), confidence double precision CHECK (confidence BETWEEN 0 AND 1),
  disposition varchar(20) NOT NULL DEFAULT 'candidate' CHECK (disposition IN ('candidate','accepted','rejected')),
  evidence_reference text, created_at timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS diagnosis_dataset_annotations_image_idx ON diagnosis_dataset_annotations(diagnosis_test_image_id, created_at DESC);
CREATE INDEX IF NOT EXISTS diagnosis_dataset_annotations_disposition_idx ON diagnosis_dataset_annotations(disposition);

INSERT INTO data_source_registry
(source_key, provider, name, url, access_type, license_name, license_url, attribution_text,
 commercial_use_allowed, model_training_allowed, redistribution_allowed, license_review_status, enabled, review_notes)
VALUES
('nasa-power','NASA','NASA POWER Agroclimatology','https://power.larc.nasa.gov/','api',
 'NASA Open Data policy; product-specific notices apply','https://power.larc.nasa.gov/',
 'Source: NASA POWER',TRUE,TRUE,TRUE,'review_required',FALSE,'Requires administrator licence review before ingestion; retain source, parameter and retrieval provenance.'),
('soilgrids','ISRIC','SoilGrids v2.0','https://www.isric.org/explore/soilgrids','api',
 'Creative Commons Attribution 4.0 International','https://creativecommons.org/licenses/by/4.0/',
 'Source: ISRIC SoilGrids; include licence attribution.',TRUE,TRUE,TRUE,'review_required',FALSE,
 '250m modelled baseline only; never represent as a field laboratory measurement.'),
('chirps','UCSB Climate Hazards Center','CHIRPS rainfall','https://www.chc.ucsb.edu/data/chirps','download',
 'Creative Commons Attribution 4.0 International','https://creativecommons.org/licenses/by/4.0/',
 'Source: UCSB Climate Hazards Center CHIRPS.',TRUE,TRUE,TRUE,'review_required',FALSE,
 'Preserve version-specific metadata and attribution.'),
('copernicus-sentinel','European Commission / ESA','Copernicus Sentinel data','https://dataspace.copernicus.eu/','api',
 'Copernicus Sentinel Data Terms - Full, Free and Open','https://dataspace.copernicus.eu/terms-and-conditions',
 'Contains modified Copernicus Sentinel data [year].',TRUE,TRUE,TRUE,'review_required',FALSE,
 'Retain acquisition identifiers, processing level, date and attribution.'),
('faostat','FAO','FAOSTAT statistics','https://www.fao.org/faostat/','api',
 'FAO database terms - permission review required','https://www.fao.org/contact-us/terms/en/',
 NULL,NULL,NULL,NULL,'review_required',FALSE,
 'Do not use commercially or for training until terms are reviewed and required written permission is obtained.'),
('worldcereal','ESA','WorldCereal reference data','https://rdm.esa-worldcereal.org/','catalogue',
 'Per-dataset licence','https://rdm.esa-worldcereal.org/',NULL,NULL,NULL,NULL,'review_required',FALSE,
 'Review the licence attached to each contributed dataset.'),
('cabi-plantwise','CABI','PlantwisePlus Knowledge Bank','https://plantwiseplusknowledgebank.org/','catalogue',
 'Publication/API-specific terms','https://www.cabi.org/plantwiseplus/',NULL,NULL,NULL,NULL,'review_required',FALSE,
 'No bulk ingestion or model training until the applicable licence is checked.')
ON CONFLICT (source_key) DO NOTHING;


-- Licence review decisions are an append-only audit trail.
CREATE OR REPLACE FUNCTION prevent_data_source_review_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'data-source licence reviews are append-only' USING ERRCODE = '55000';
END; $$;
DROP TRIGGER IF EXISTS data_source_license_reviews_immutable ON data_source_license_reviews;
CREATE TRIGGER data_source_license_reviews_immutable
  BEFORE UPDATE OR DELETE ON data_source_license_reviews
  FOR EACH ROW EXECUTE FUNCTION prevent_data_source_review_mutation();
DROP TRIGGER IF EXISTS data_source_license_reviews_no_truncate ON data_source_license_reviews;
CREATE TRIGGER data_source_license_reviews_no_truncate
  BEFORE TRUNCATE ON data_source_license_reviews
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_decision_event_truncate();

-- Keep all photographs belonging to the same farmer in one split to prevent train/test leakage.
CREATE OR REPLACE FUNCTION prevent_farmer_dataset_split_leakage() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_farmer uuid;
  conflicting_split text;
BEGIN
  IF NEW.split = 'unassigned' THEN RETURN NEW; END IF;
  SELECT u.farmer_id INTO target_farmer
    FROM diagnosis_test_images t JOIN upload_records u ON u.id = t.upload_id
   WHERE t.id = NEW.diagnosis_test_image_id;
  IF target_farmer IS NOT NULL THEN
    SELECT a.split INTO conflicting_split
      FROM diagnosis_dataset_assets a
      JOIN diagnosis_test_images other_image ON other_image.id = a.diagnosis_test_image_id
      JOIN upload_records other_upload ON other_upload.id = other_image.upload_id
     WHERE other_upload.farmer_id = target_farmer
       AND a.id IS DISTINCT FROM NEW.id
       AND a.split <> 'unassigned'
       AND a.split <> NEW.split
     LIMIT 1;
    IF conflicting_split IS NOT NULL THEN
      RAISE EXCEPTION 'photos from the same farmer must remain in one dataset split' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.review_status = 'approved' AND NEW.split IS DISTINCT FROM OLD.split THEN
    RAISE EXCEPTION 'an approved dataset split cannot be changed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS diagnosis_dataset_farmer_split_guard ON diagnosis_dataset_assets;
CREATE TRIGGER diagnosis_dataset_farmer_split_guard
  BEFORE INSERT OR UPDATE OF split, diagnosis_test_image_id ON diagnosis_dataset_assets
  FOR EACH ROW EXECUTE FUNCTION prevent_farmer_dataset_split_leakage();
