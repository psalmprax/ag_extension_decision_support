-- Aggregate-only reconciliation. Run on a confirmed read-only production clone.
-- No account IDs, farmer IDs, names, credentials or observations leave the database.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = public, pg_catalog;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '5s';

SELECT 'membership_affiliation_mismatch' AS check_name, count(*) AS affected
  FROM tenant_memberships m JOIN users u ON u.id = m.user_id
  WHERE m.tenant_id IS DISTINCT FROM u.tenant_id
     OR m.role <> CASE WHEN u.role = 'agent' THEN 'extension_officer' ELSE u.role END
UNION ALL SELECT 'officer_missing_membership', count(*) FROM users u
  WHERE u.role IN ('agent','extension_officer') AND u.tenant_id IS NOT NULL AND u.is_demo IS FALSE
    AND NOT EXISTS (SELECT 1 FROM tenant_memberships m WHERE m.user_id = u.id AND m.tenant_id = u.tenant_id)
UNION ALL SELECT 'officer_invalid_manager', count(*) FROM users u
  WHERE u.role IN ('agent','extension_officer') AND u.is_active IS TRUE AND u.is_demo IS FALSE
    AND u.tenant_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM users mgr WHERE mgr.id = u.manager_id AND mgr.tenant_id = u.tenant_id
        AND mgr.role = 'regional_manager' AND mgr.is_active IS TRUE AND mgr.is_demo IS FALSE)
UNION ALL SELECT 'farmer_invalid_officer', count(*) FROM farmers f JOIN users u ON u.id = f.assigned_officer_id
  WHERE f.is_active IS TRUE AND f.is_demo IS FALSE
    AND (u.tenant_id IS DISTINCT FROM f.tenant_id OR u.role NOT IN ('agent','extension_officer') OR u.is_active IS NOT TRUE)
UNION ALL SELECT 'outcome_missing_farmer', count(*) FROM recommendation_outcomes WHERE farmer_id IS NULL
UNION ALL SELECT 'outcome_visit_farmer_mismatch', count(*) FROM recommendation_outcomes o JOIN visits v ON v.id = o.visit_id
  WHERE v.farmer_id IS DISTINCT FROM o.farmer_id
UNION ALL SELECT 'outcome_photo_farmer_mismatch', count(*) FROM recommendation_outcomes o
  LEFT JOIN upload_records p ON p.id = o.follow_up_photo_id
  WHERE o.follow_up_photo_id IS NOT NULL AND (p.id IS NULL OR p.farmer_id IS DISTINCT FROM o.farmer_id)
UNION ALL SELECT 'unvalidated_constraints', count(*) FROM pg_constraint c
  JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND NOT c.convalidated
UNION ALL SELECT 'invalid_indexes', count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT (i.indisvalid AND i.indisready)
UNION ALL SELECT 'unfinished_migrations', count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;

ROLLBACK;
