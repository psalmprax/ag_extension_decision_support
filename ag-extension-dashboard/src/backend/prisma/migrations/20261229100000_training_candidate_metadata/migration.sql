-- Training eligibility is separate from held-out evaluation. This view
-- exposes only metadata; raw media transfer needs its own rights review.
BEGIN;
CREATE VIEW diagnosis_eligible_training_assets AS
SELECT a.id AS asset_id,a.content_hash,a.crop,a.label,a.dataset_key
  FROM diagnosis_dataset_assets a
  JOIN diagnosis_test_images t ON t.id=a.image_id
  JOIN upload_records u ON u.id=t.upload_id
  JOIN users owner ON owner.id=u.owner_user_id
  JOIN users reviewer ON reviewer.id=a.reviewed_by
  LEFT JOIN farmers f ON f.id=u.farmer_id
  LEFT JOIN data_consents c ON c.id=a.consent_id
  LEFT JOIN data_source_policies p ON p.id=a.source_policy_id
 WHERE a.review_status='approved' AND a.split='train' AND a.training_allowed
   AND a.submitted_by IS NOT NULL AND a.reviewed_by<>a.submitted_by AND a.reviewed_by<>t.labelled_by
   AND reviewer.role='admin' AND reviewer.is_system_admin IS TRUE
   AND reviewer.is_active IS TRUE AND reviewer.is_demo IS NOT TRUE
   AND u.status='active' AND u.scan_status='clean' AND u.sha256=a.content_hash
   AND t.crop=a.crop AND t.label=a.label
   AND owner.is_active IS TRUE AND owner.is_demo IS NOT TRUE
   AND ((a.source_type='field_collected' AND f.id IS NOT NULL AND f.is_active IS TRUE AND f.is_demo IS NOT TRUE
         AND f.tenant_id IS NOT DISTINCT FROM u.tenant_id
         AND c.farmer_id=f.id AND c.tenant_id IS NOT DISTINCT FROM f.tenant_id
         AND c.recorded_by=f.user_id AND c.purpose='agricultural_ai_dataset_use' AND c.status='granted'
         AND c.metadata->'commercialUseAllowed'='true'::jsonb
         AND c.metadata->'trainingAllowed'='true'::jsonb)
       OR (a.source_type IN ('public_dataset','partner_provided') AND u.farmer_id IS NULL
         AND p.status='active' AND p.rights_verified IS TRUE
         AND (p.expires_at IS NULL OR p.expires_at>clock_timestamp())
         AND p.permitted_uses ? 'commercial_service' AND p.permitted_uses ? 'persistent_storage'
         AND p.permitted_uses ? 'model_training'
         AND EXISTS (SELECT 1 FROM users pr WHERE pr.id=p.reviewed_by AND pr.role='admin'
            AND pr.is_system_admin IS TRUE AND pr.is_active IS TRUE AND pr.is_demo IS NOT TRUE)));
COMMIT;
