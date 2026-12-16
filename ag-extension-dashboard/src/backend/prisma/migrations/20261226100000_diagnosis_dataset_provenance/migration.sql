-- Reviewed dataset assets; historical labels alone confer no evaluation rights.
BEGIN;
CREATE TABLE diagnosis_dataset_assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    image_id UUID NOT NULL REFERENCES diagnosis_test_images(id) ON DELETE CASCADE ON UPDATE NO ACTION,
    source_type VARCHAR(30) NOT NULL CHECK (source_type IN ('field_collected','public_dataset','partner_provided')),
    dataset_key VARCHAR(120) NOT NULL,
    split VARCHAR(20) NOT NULL CHECK (split IN ('train','validation','test')),
    content_hash CHAR(64) NOT NULL CHECK (content_hash ~ '^[a-f0-9]{64}$'),
    crop VARCHAR(80) NOT NULL,
    label VARCHAR(160) NOT NULL,
    source_policy_id UUID REFERENCES data_source_policies(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
    consent_id UUID REFERENCES data_consents(id) ON DELETE SET NULL ON UPDATE NO ACTION,
    evidence_reference TEXT NOT NULL CHECK (length(trim(evidence_reference)) BETWEEN 10 AND 2000),
    evaluation_allowed BOOLEAN NOT NULL,
    training_allowed BOOLEAN NOT NULL,
    external_processing_allowed BOOLEAN NOT NULL,
    review_status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending','approved','rejected','revoked')),
    submitted_by UUID REFERENCES users(id) ON DELETE SET NULL ON UPDATE NO ACTION,
    submitted_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL ON UPDATE NO ACTION,
    reviewed_at TIMESTAMP(6),
    review_method VARCHAR(30) CHECK (review_method IN ('agronomist_reviewed','lab_confirmed')),
    review_evidence TEXT,
    reviewer_qualification TEXT,
    revoked_by UUID REFERENCES users(id) ON DELETE SET NULL ON UPDATE NO ACTION,
    revoked_at TIMESTAMP(6),
    revocation_reason TEXT,
    CHECK (review_status<>'revoked' OR (revoked_at IS NOT NULL AND revocation_reason IS NOT NULL AND length(trim(revocation_reason))>=10)),
    CHECK (source_type='field_collected' OR source_policy_id IS NOT NULL),
    CHECK (split<>'train' OR training_allowed),
    CHECK (split='train' OR evaluation_allowed),
    CHECK (review_status<>'approved' OR (reviewed_at IS NOT NULL AND review_method IS NOT NULL
       AND review_evidence IS NOT NULL AND reviewer_qualification IS NOT NULL))
);
CREATE INDEX diagnosis_dataset_assets_image_id_review_status_idx ON diagnosis_dataset_assets(image_id,review_status);
CREATE INDEX diagnosis_dataset_assets_split_review_status_idx ON diagnosis_dataset_assets(split,review_status);
CREATE UNIQUE INDEX diagnosis_dataset_assets_one_current_idx ON diagnosis_dataset_assets(image_id)
    WHERE review_status IN ('pending','approved');

CREATE TABLE diagnosis_dataset_split_bindings (
    binding_key CHAR(64) PRIMARY KEY,
    split VARCHAR(20) NOT NULL CHECK (split IN ('train','validation','test')),
    registered_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE FUNCTION guard_diagnosis_dataset_split_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    RAISE EXCEPTION 'Dataset split bindings cannot be silently rewritten' USING ERRCODE='55000';
END;
$$;
CREATE TRIGGER diagnosis_dataset_split_binding_immutable BEFORE UPDATE OR DELETE ON diagnosis_dataset_split_bindings
    FOR EACH ROW EXECUTE FUNCTION guard_diagnosis_dataset_split_binding();

-- Immutable evidence facts and legal review transitions. FK SET NULL may
-- remove personal identities/consent after erasure, invalidating eligibility.
CREATE FUNCTION guard_diagnosis_dataset_asset() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF (to_jsonb(NEW) - ARRAY['review_status','reviewed_by','reviewed_at','review_method',
           'review_evidence','reviewer_qualification','submitted_by','consent_id','revoked_by','revoked_at','revocation_reason'])
        IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['review_status','reviewed_by','reviewed_at','review_method',
           'review_evidence','reviewer_qualification','submitted_by','consent_id','revoked_by','revoked_at','revocation_reason']) THEN
        RAISE EXCEPTION 'Dataset provenance is immutable; submit a new version' USING ERRCODE='55000';
    END IF;
    IF NEW.submitted_by IS DISTINCT FROM OLD.submitted_by AND NEW.submitted_by IS NOT NULL
       OR NEW.consent_id IS DISTINCT FROM OLD.consent_id AND NEW.consent_id IS NOT NULL THEN
        RAISE EXCEPTION 'Dataset submitter and consent cannot be reassigned' USING ERRCODE='55000';
    END IF;
    IF OLD.review_status IN ('pending','approved') AND NEW.review_status='revoked' THEN
        IF NEW.revoked_at IS NULL OR NEW.revocation_reason IS NULL OR length(trim(NEW.revocation_reason))<10
           OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
           OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
           OR NEW.review_method IS DISTINCT FROM OLD.review_method
           OR NEW.review_evidence IS DISTINCT FROM OLD.review_evidence
           OR NEW.reviewer_qualification IS DISTINCT FROM OLD.reviewer_qualification THEN
            RAISE EXCEPTION 'Revocation must preserve review evidence' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
       OR NEW.revocation_reason IS DISTINCT FROM OLD.revocation_reason
       OR (NEW.revoked_by IS DISTINCT FROM OLD.revoked_by AND NEW.revoked_by IS NOT NULL) THEN
        RAISE EXCEPTION 'Revocation evidence is immutable' USING ERRCODE='55000';
    END IF;
    IF OLD.review_status='pending' AND NEW.review_status IN ('approved','rejected') THEN
        IF NEW.reviewed_by IS NULL OR NEW.submitted_by IS NULL OR NEW.reviewed_by=NEW.submitted_by
           OR EXISTS (SELECT 1 FROM diagnosis_test_images t WHERE t.id=OLD.image_id AND t.labelled_by=NEW.reviewed_by) THEN
            RAISE EXCEPTION 'Independent reviewer required' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.review_status IS DISTINCT FROM OLD.review_status
       OR (NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by AND NEW.reviewed_by IS NOT NULL)
       OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
       OR NEW.review_method IS DISTINCT FROM OLD.review_method
       OR NEW.review_evidence IS DISTINCT FROM OLD.review_evidence
       OR NEW.reviewer_qualification IS DISTINCT FROM OLD.reviewer_qualification THEN
        RAISE EXCEPTION 'Dataset review evidence is immutable' USING ERRCODE='55000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER diagnosis_dataset_asset_guard BEFORE UPDATE ON diagnosis_dataset_assets
    FOR EACH ROW EXECUTE FUNCTION guard_diagnosis_dataset_asset();

-- Permanent invalidation of already admitted versions when evidence changes.
-- Later reactivation/relabeling must undergo new independent review.
CREATE FUNCTION invalidate_diagnosis_assets_on_image_change() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $imagechange$
BEGIN
    IF NEW.crop IS DISTINCT FROM OLD.crop OR NEW.label IS DISTINCT FROM OLD.label
       OR NEW.labelled_by IS DISTINCT FROM OLD.labelled_by OR NEW.upload_id IS DISTINCT FROM OLD.upload_id THEN
        UPDATE diagnosis_dataset_assets SET review_status='revoked',revoked_at=NOW(),
          revocation_reason='Source label or image identity changed'
          WHERE image_id=OLD.id AND review_status IN ('pending','approved');
    END IF;
    RETURN NEW;
END;
$imagechange$;
CREATE TRIGGER diagnosis_asset_image_change AFTER UPDATE ON diagnosis_test_images
    FOR EACH ROW EXECUTE FUNCTION invalidate_diagnosis_assets_on_image_change();

CREATE FUNCTION invalidate_diagnosis_assets_on_upload_change() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $uploadchange$
BEGIN
    IF NEW.sha256 IS DISTINCT FROM OLD.sha256 OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.scan_status IS DISTINCT FROM OLD.scan_status OR NEW.farmer_id IS DISTINCT FROM OLD.farmer_id
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
       OR NEW.storage_key IS DISTINCT FROM OLD.storage_key THEN
        UPDATE diagnosis_dataset_assets SET review_status='revoked',revoked_at=NOW(),
          revocation_reason='Source upload integrity or scope changed'
          WHERE image_id IN (SELECT id FROM diagnosis_test_images WHERE upload_id=OLD.id)
            AND review_status IN ('pending','approved');
    END IF;
    RETURN NEW;
END;
$uploadchange$;
CREATE TRIGGER diagnosis_asset_upload_change AFTER UPDATE ON upload_records
    FOR EACH ROW EXECUTE FUNCTION invalidate_diagnosis_assets_on_upload_change();

CREATE FUNCTION invalidate_diagnosis_assets_on_consent_change() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $consentchange$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.metadata IS DISTINCT FROM OLD.metadata
       OR NEW.farmer_id IS DISTINCT FROM OLD.farmer_id OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.purpose IS DISTINCT FROM OLD.purpose THEN
        UPDATE diagnosis_dataset_assets SET review_status='revoked',revoked_at=NOW(),
          revocation_reason='Dataset consent changed or was withdrawn'
          WHERE consent_id=OLD.id AND review_status IN ('pending','approved');
    END IF;
    RETURN NEW;
END;
$consentchange$;
CREATE TRIGGER diagnosis_asset_consent_change AFTER UPDATE ON data_consents
    FOR EACH ROW EXECUTE FUNCTION invalidate_diagnosis_assets_on_consent_change();

CREATE FUNCTION invalidate_diagnosis_assets_on_policy_change() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $policychange$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        UPDATE diagnosis_dataset_assets SET review_status='revoked',revoked_at=NOW(),
          revocation_reason='Source policy status changed'
          WHERE source_policy_id=OLD.id AND review_status IN ('pending','approved');
    END IF;
    RETURN NEW;
END;
$policychange$;
CREATE TRIGGER diagnosis_asset_policy_change AFTER UPDATE ON data_source_policies
    FOR EACH ROW EXECUTE FUNCTION invalidate_diagnosis_assets_on_policy_change();

-- This view grants no access to the bytes itself. Every evaluator must also
-- verify the actual content hash and recheck eligibility before dispatch.
CREATE VIEW diagnosis_eligible_evaluation_assets AS
SELECT a.id AS asset_id,a.image_id,a.content_hash,a.crop,a.label,a.dataset_key,
       u.storage_key,u.farmer_id
  FROM diagnosis_dataset_assets a
  JOIN diagnosis_test_images t ON t.id=a.image_id
  JOIN upload_records u ON u.id=t.upload_id
  JOIN users owner ON owner.id=u.owner_user_id
  JOIN users reviewer ON reviewer.id=a.reviewed_by
  LEFT JOIN farmers f ON f.id=u.farmer_id
  LEFT JOIN data_consents c ON c.id=a.consent_id
  LEFT JOIN data_source_policies p ON p.id=a.source_policy_id
 WHERE a.review_status='approved' AND a.split='test' AND a.evaluation_allowed
   AND a.external_processing_allowed
   AND a.submitted_by IS NOT NULL AND a.reviewed_by<>a.submitted_by AND a.reviewed_by<>t.labelled_by
   AND reviewer.is_system_admin IS TRUE AND reviewer.is_active IS TRUE AND reviewer.is_demo IS NOT TRUE
   AND u.status='active' AND u.scan_status='clean' AND u.sha256=a.content_hash
   AND t.crop=a.crop AND t.label=a.label
   AND owner.is_active IS TRUE AND owner.is_demo IS NOT TRUE
   AND ((a.source_type='field_collected' AND f.id IS NOT NULL AND f.is_active IS TRUE AND f.is_demo IS NOT TRUE
         AND f.tenant_id IS NOT DISTINCT FROM u.tenant_id
         AND c.farmer_id=f.id AND c.tenant_id IS NOT DISTINCT FROM f.tenant_id
         AND c.recorded_by=f.user_id AND c.purpose='agricultural_ai_dataset_use' AND c.status='granted'
         AND c.metadata->'evaluationAllowed'='true'::jsonb
         AND c.metadata->'commercialUseAllowed'='true'::jsonb
         AND c.metadata->'externalProcessingAllowed'='true'::jsonb)
       OR (a.source_type IN ('public_dataset','partner_provided') AND u.farmer_id IS NULL
         AND p.status='active' AND p.rights_verified IS TRUE
         AND (p.expires_at IS NULL OR p.expires_at > clock_timestamp())
         AND p.permitted_uses ? 'commercial_service' AND p.permitted_uses ? 'persistent_storage'
         AND EXISTS (SELECT 1 FROM users pr WHERE pr.id=p.reviewed_by AND pr.role='admin'
            AND pr.is_system_admin IS TRUE AND pr.is_active IS TRUE AND pr.is_demo IS NOT TRUE)));
COMMIT;
