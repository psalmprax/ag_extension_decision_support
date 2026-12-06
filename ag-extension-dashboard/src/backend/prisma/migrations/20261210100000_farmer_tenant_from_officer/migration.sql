-- Every list of farmers now keeps staff to their own organisation, as the Farmers list always has.
-- A real farmer with no organisation on record would drop off their officer's and manager's map,
-- visits and other pages (the Farmers list already hid them), so the empty values are filled, most
-- specific source first:
--   1. the assigned officer's organisation (a farmer is always in their officer's organisation);
--   2. the organisation of the farmer's own account;
--   3. on an installation with exactly one real organisation, that organisation.
-- Anything still empty (several organisations and no officer or account to go by) is left for an
-- administrator. Only empty values are filled; demo records are not touched.
--
-- No farmer is ever put in the live checks' fixture organisation (e0000000-0000-4000-8000-000000000001,
-- REAL_WORLD_TENANT_ID in src/seed/realWorldSeed.ts): every fixture reset deletes the farmers in it.
-- It is not counted as a real organisation in step 3 either.
--
-- Every farmer filled is recorded in farmer_tenant_backfill with the organisation set and why, so
-- the change can be audited and, if needed, undone:
--   UPDATE farmers f SET tenant_id = NULL FROM farmer_tenant_backfill b
--    WHERE b.farmer_id = f.id AND f.tenant_id = b.tenant_id;
-- The record has no foreign keys, so it outlives deleted farmers and organisations. It is owned by
-- this SQL, not schema.prisma (allowlisted in scripts/prisma-migration-replay-check.cjs): a future
-- `prisma migrate dev` must not be allowed to drop it.

CREATE TABLE IF NOT EXISTS farmer_tenant_backfill (
  farmer_id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL,
  source VARCHAR(40) NOT NULL,
  filled_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

WITH filled AS (
  UPDATE farmers f
     SET tenant_id = u.tenant_id
    FROM users u
   WHERE f.tenant_id IS NULL
     AND NOT COALESCE(f.is_demo, false)
     AND u.id = f.assigned_officer_id
     AND u.tenant_id IS NOT NULL
     AND u.tenant_id <> 'e0000000-0000-4000-8000-000000000001'
  RETURNING f.id, f.tenant_id
)
INSERT INTO farmer_tenant_backfill (farmer_id, tenant_id, source)
SELECT id, tenant_id, 'assigned_officer' FROM filled
ON CONFLICT (farmer_id) DO NOTHING;

WITH filled AS (
  UPDATE farmers f
     SET tenant_id = u.tenant_id
    FROM users u
   WHERE f.tenant_id IS NULL
     AND NOT COALESCE(f.is_demo, false)
     AND u.id = f.user_id
     AND u.tenant_id IS NOT NULL
     AND u.tenant_id <> 'e0000000-0000-4000-8000-000000000001'
  RETURNING f.id, f.tenant_id
)
INSERT INTO farmer_tenant_backfill (farmer_id, tenant_id, source)
SELECT id, tenant_id, 'farmer_account' FROM filled
ON CONFLICT (farmer_id) DO NOTHING;

WITH real_organisations AS (
  SELECT id FROM tenants WHERE id <> 'e0000000-0000-4000-8000-000000000001'
), only_organisation AS (
  SELECT id FROM real_organisations WHERE (SELECT COUNT(*) FROM real_organisations) = 1
), filled AS (
  UPDATE farmers f
     SET tenant_id = o.id
    FROM only_organisation o
   WHERE f.tenant_id IS NULL
     AND NOT COALESCE(f.is_demo, false)
  RETURNING f.id, f.tenant_id
)
INSERT INTO farmer_tenant_backfill (farmer_id, tenant_id, source)
SELECT id, tenant_id, 'only_organisation' FROM filled
ON CONFLICT (farmer_id) DO NOTHING;
