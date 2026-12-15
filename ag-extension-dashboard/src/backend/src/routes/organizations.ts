import { Router, Request, Response } from 'express';
import { authorize } from '@/middleware/authorize';
import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { safeError } from '@/utils/safeResponse';
import { approveOfficerMembership, MembershipApprovalError } from '@/services/tenantMembershipApproval';

const router = Router();
router.use(authorize(['admin', 'regional_manager', 'extension_officer', 'farmer']));

const supportedCurrencies = new Set(['USD', 'KES', 'MWK', 'ZMW', 'TZS', 'UGX', 'CAD', 'EUR', 'GBP']);
const supportedLanguages = new Set(['en', 'fr', 'sw', 'es', 'de', 'pt']);

function validateConfigUpdate(input: Record<string, unknown>): string | null {
  const { name, region, currency, language, capabilities } = input;
  if (name !== undefined && (typeof name !== 'string' || name.trim().length < 2 || name.length > 160)) return 'name must be between 2 and 160 characters';
  if (region !== undefined && (typeof region !== 'string' || region.length > 100)) return 'region is invalid';
  if (currency !== undefined && (typeof currency !== 'string' || !supportedCurrencies.has(currency))) return 'Unsupported currency';
  if (language !== undefined && (typeof language !== 'string' || !supportedLanguages.has(language))) return 'Unsupported release language';
  if (capabilities !== undefined && (typeof capabilities !== 'object' || capabilities === null || Array.isArray(capabilities))) return 'capabilities must be an object';
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requestedTenant(req: Request): string | null | undefined {
  const value = req.query.tenantId;
  if (value === undefined) return null;
  return typeof value === 'string' && UUID.test(value) ? value : undefined;
}

router.get('/config', async (req: Request, res: Response) => {
  try {
    const target = requestedTenant(req);
    if (target === undefined) return res.status(400).json({ success: false, error: 'Invalid tenant identifier' });
    if (!req.user?.userId) return res.status(403).json({ success: false, error: 'Tenant access denied' });
    const result = await query(
      `SELECT t.id, t.name, t.region, t.default_currency, t.default_language, t.capabilities, t.created_at, t.updated_at
       FROM tenants t JOIN users actor ON actor.id = $1
       WHERE actor.is_active = true
         AND (CASE WHEN actor.role = 'agent' THEN 'extension_officer' ELSE actor.role END) = $2
         AND t.id = COALESCE($3::uuid, actor.tenant_id)
         AND (t.id = actor.tenant_id OR
              (actor.role = 'admin' AND actor.is_system_admin = true AND COALESCE(actor.is_demo, false) = false AND $4::boolean = false))`,
      [req.user.userId, req.user.role, target, Boolean(req.user.isDemo)]
    );
    if (!result.rows[0]) return res.status(403).json({ success: false, error: 'Tenant access denied' });
    return res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    logger.error('Get organization config error:', error);
    return safeError(res, 500, 'Failed to load organization configuration');
  }
});

router.patch('/config', authorize(['admin']), async (req: Request, res: Response) => {
  try {
    const target = requestedTenant(req);
    if (target === undefined) return res.status(400).json({ success: false, error: 'Invalid tenant identifier' });
    if (!req.user?.userId || req.user.isDemo) return res.status(403).json({ success: false, error: 'Tenant access denied' });
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ success: false, error: 'Invalid configuration payload' });
    }
    const input = req.body as Record<string, unknown>;
    const validationError = validateConfigUpdate(input);
    if (validationError) return res.status(400).json({ success: false, error: validationError });
    const { name, region, currency, language, capabilities } = input;

    const result = await query(
      `WITH actor AS MATERIALIZED (
         SELECT tenant_id, is_system_admin FROM users
         WHERE id = $1 AND role = 'admin' AND is_active = true AND COALESCE(is_demo, false) = false
         FOR UPDATE
       )
       UPDATE tenants t
       SET name = COALESCE($3, t.name), region = COALESCE($4, t.region),
           default_currency = COALESCE($5, t.default_currency),
           default_language = COALESCE($6, t.default_language),
           capabilities = COALESCE($7::jsonb, t.capabilities), updated_at = NOW()
       FROM actor
       WHERE t.id = COALESCE($2::uuid, actor.tenant_id)
         AND (t.id = actor.tenant_id OR actor.is_system_admin = true)
       RETURNING t.id, t.name, t.region, t.default_currency, t.default_language, t.capabilities, t.updated_at`,
      [req.user.userId, target, name === undefined ? null : String(name).trim(), region ?? null, currency ?? null, language ?? null, capabilities === undefined ? null : JSON.stringify(capabilities)]
    );
    if (!result.rows[0]) return res.status(403).json({ success: false, error: 'Tenant access denied' });
    return res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    logger.error('Update organization config error:', error);
    return safeError(res, 500, 'Failed to update organization configuration');
  }
});

// Explicit onboarding only. Geography and public signup never grant membership.
router.post('/memberships/approve', authorize(['admin']), async (req: Request, res: Response) => {
  try {
    if (!req.user?.userId || req.user.isDemo) return res.status(403).json({ success: false, error: 'Membership approval denied' });
    const { userId, tenantId, managerId } = req.body ?? {};
    if (![userId, tenantId, managerId].every(value => typeof value === 'string' && UUID.test(value))) {
      return res.status(400).json({ success: false, error: 'Valid userId, tenantId and managerId are required' });
    }
    const result = await approveOfficerMembership(req.user.userId.toLowerCase(), { userId: userId.toLowerCase(), tenantId: tenantId.toLowerCase(), managerId: managerId.toLowerCase() });
    return res.status(201).json({ success: true, data: result });
  } catch (error) {
    if (error instanceof MembershipApprovalError) return res.status(error.status).json({ success: false, error: error.message });
    logger.error('Membership approval failed:', error);
    return safeError(res, 500, 'Membership approval failed');
  }
});

export default router;
