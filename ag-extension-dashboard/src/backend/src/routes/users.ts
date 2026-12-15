import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import type { PoolClient } from 'pg';
import { query, getPool, withTransaction, type TypedQueryResult } from '@/services/databaseService';
import type { UserRow, UserPublicRow } from '@/types/rowTypes';
import { mapUserPublicRows, mapUserPublicRow, mapUserRows } from '@/types/dtos';
import { logger } from '@/utils/logger';
import { authorize } from '@/middleware/authorize';
import { safeError } from '@/utils/safeResponse';
import { isSystemAdminUser } from '@/services/systemAdminService';
import {
    acquireUserSessionLock,
    revokeAllUserSessionsInTransaction,
    publishSessionRevocations,
} from '@/services/sessionService';
import { demoSql } from '@/services/demoScope';
import { validateRecordScope } from '@/services/demoRecordScope';
import { computeSubscriptionPeriodEnd } from '@/services/subscriptionUtils';
import {
    buildUserColumns,
    buildSubscriptionJoin,
    buildUserSubscriptionSelect,
    SUBSCRIPTION_SELECT_COLUMNS,
} from '@/services/userQueryBuilder';
import { defaultCountryName } from '@/services/country/phone';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INACTIVE_STRIPE_SUBSCRIPTION_STATUSES = new Set(['canceled', 'expired', 'incomplete_expired']);
const STRIPE_MANAGED_PLAN_CONFLICT_MESSAGE =
    'Cannot reassign plan while the user has an active Stripe-managed subscription. Cancel or update the subscription in Stripe first.';

class PlanAssignmentConflictError extends Error {
    constructor(message: string = STRIPE_MANAGED_PLAN_CONFLICT_MESSAGE) {
        super(message);
        this.name = 'PlanAssignmentConflictError';
    }
}

interface PlanLookupRow {
    id: string;
    name: string;
    price: string | number;
    interval: string | null;
}

interface ExistingSubscriptionRow {
    id: string;
    plan_id: string;
    status?: string | null;
    stripe_subscription_id?: string | null;
    price?: string | number;
}

function hasActiveStripeSubscription(existing: ExistingSubscriptionRow | undefined): boolean {
    const stripeSubscriptionId =
        typeof existing?.stripe_subscription_id === 'string'
            ? existing.stripe_subscription_id.trim()
            : '';
    if (!stripeSubscriptionId) return false;
    const status = typeof existing?.status === 'string' ? existing.status.trim().toLowerCase() : '';
    return !INACTIVE_STRIPE_SUBSCRIPTION_STATUSES.has(status);
}

function extractOptionalPlanId(body: Record<string, unknown>): {
    provided: boolean;
    planId: string | null;
    error?: string;
} {
    const raw = body.planId ?? body.plan_id;
    if (raw === undefined || raw === null || raw === '') {
        return { provided: false, planId: null };
    }
    if (typeof raw !== 'string') {
        return { provided: true, planId: null, error: 'planId must be a string' };
    }
    const trimmed = raw.trim();
    if (!UUID_RE.test(trimmed)) {
        return { provided: true, planId: null, error: 'Invalid planId format' };
    }
    return { provided: true, planId: trimmed };
}

async function resolveActivePlan(planId: string): Promise<PlanLookupRow | null> {
    const { rows } = await query<PlanLookupRow>(
        `SELECT id, name, price, interval
         FROM subscription_plans
         WHERE id = $1 AND is_active = true`,
        [planId]
    );
    return rows[0] ?? null;
}

async function txQuery<T = Record<string, unknown>>(
    client: PoolClient,
    text: string,
    params?: unknown[]
): Promise<TypedQueryResult<T>> {
    const res = await client.query(text, params);
    return res as unknown as TypedQueryResult<T>;
}

async function runWithColumnFallback<T>(
    client: PoolClient,
    primary: () => Promise<TypedQueryResult<T>>,
    fallback: () => Promise<TypedQueryResult<T>>
): Promise<T[]> {
    const savepoint = 'sp_users_col_fallback';
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
        const res = await primary();
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        return res.rows || [];
    } catch (dbErr: unknown) {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        if (!isMissingColumnError(dbErr)) throw dbErr;
        logger.warn('users table lacks country or last_login_at column; using fallback query');
        const fallbackRes = await fallback();
        return fallbackRes.rows || [];
    }
}

async function upsertUserSubscription(
    client: PoolClient,
    userId: string,
    planId: string,
    now: Date,
    periodEnd: Date
): Promise<string | undefined> {
    const upserted = await txQuery<{ id: string }>(
        client,
        `INSERT INTO subscriptions (
             user_id, plan_id, status, current_period_start, current_period_end,
             cancel_at_period_end, stripe_subscription_id, expiry_notification_sent, updated_at
         )
         VALUES ($1, $2, 'active', $3, $4, false, NULL, false, NOW())
         ON CONFLICT (user_id) DO UPDATE
           SET plan_id = EXCLUDED.plan_id,
               status = 'active',
               current_period_start = EXCLUDED.current_period_start,
               current_period_end = EXCLUDED.current_period_end,
               cancel_at_period_end = false,
               stripe_subscription_id = NULL,
               expiry_notification_sent = false,
               updated_at = NOW()
           WHERE subscriptions.stripe_subscription_id IS NULL
              OR btrim(subscriptions.stripe_subscription_id) = ''
              OR lower(btrim(COALESCE(subscriptions.status, ''))) IN ('canceled', 'expired', 'incomplete_expired')
         RETURNING id`,
        [userId, planId, now, periodEnd]
    );
    return upserted.rows[0]?.id;
}

async function resetSubscriptionUsage(client: PoolClient, subscriptionId: string): Promise<void> {
    await txQuery(
        client,
        `INSERT INTO usage (
             subscription_id, sms_count, ai_chat_count, report_count,
             ai_vision_count, speech_count, whatsapp_count, last_reset_at, updated_at
         )
         VALUES ($1, 0, 0, 0, 0, 0, 0, NOW(), NOW())
         ON CONFLICT (subscription_id) DO UPDATE
           SET sms_count = 0,
               ai_chat_count = 0,
               report_count = 0,
               ai_vision_count = 0,
               speech_count = 0,
               whatsapp_count = 0,
               last_reset_at = NOW(),
               updated_at = NOW()`,
        [subscriptionId]
    );
}

async function recordPlanChangeEvent(
    client: PoolClient,
    subscriptionId: string,
    existing: { plan_id: string; price?: string | number } | undefined,
    plan: PlanLookupRow
): Promise<void> {
    if (!existing || existing.plan_id === plan.id) return;
    await txQuery(
        client,
        `INSERT INTO subscription_change_events (
             subscription_id, from_plan_id, to_plan_id, from_price, to_price
         )
         VALUES ($1, $2, $3, $4, $5)`,
        [
            subscriptionId,
            existing.plan_id,
            plan.id,
            existing.price != null ? Number(existing.price) : 0,
            plan.price != null ? Number(plan.price) : 0,
        ]
    );
}

async function assignUserPlan(
    client: PoolClient,
    userId: string,
    plan: PlanLookupRow
): Promise<{ periodEnd: Date }> {
    // Serialize per-user plan mutations so concurrent requests cannot read the
    // same previous plan and log a stale from_plan_id / from_price change event.
    await txQuery(
        client,
        `SELECT pg_advisory_xact_lock(hashtext('user_plan'), hashtext($1))`,
        [userId]
    );
    const now = new Date();
    const periodEnd = computeSubscriptionPeriodEnd(plan.interval, now);
    const existingRes = await txQuery<ExistingSubscriptionRow>(
        client,
        `SELECT s.id, s.plan_id, s.status, s.stripe_subscription_id, sp.price
         FROM subscriptions s
         LEFT JOIN subscription_plans sp ON sp.id = s.plan_id
         WHERE s.user_id = $1
         FOR UPDATE OF s`,
        [userId]
    );
    const existing = existingRes.rows[0];
    if (hasActiveStripeSubscription(existing)) {
        throw new PlanAssignmentConflictError();
    }
    const subscriptionId = await upsertUserSubscription(client, userId, plan.id, now, periodEnd);
    if (!subscriptionId) {
        throw new PlanAssignmentConflictError();
    }
    await resetSubscriptionUsage(client, subscriptionId);
    await recordPlanChangeEvent(client, subscriptionId, existing, plan);
    return { periodEnd };
}

function mergePlanIntoRow(row: UserPublicRow, plan: PlanLookupRow, periodEnd: Date): UserPublicRow {
    return {
        ...row,
        plan_id: plan.id,
        plan_name: plan.name,
        plan_price: plan.price,
        subscription_status: 'active',
        subscription_period_end: periodEnd,
    };
}

async function resolveRequestedPlan(body: Record<string, unknown>): Promise<{
    provided: boolean;
    plan: PlanLookupRow | null;
    error?: string;
}> {
    const planInput = extractOptionalPlanId(body);
    if (planInput.error) {
        return { provided: true, plan: null, error: planInput.error };
    }
    if (!planInput.provided || !planInput.planId) {
        return { provided: false, plan: null };
    }
    const plan = await resolveActivePlan(planInput.planId);
    if (!plan) {
        return { provided: true, plan: null, error: 'Subscription plan not found or inactive' };
    }
    return { provided: true, plan };
}

async function finalizeUserWithPlan(
    client: PoolClient,
    userRow: UserPublicRow | undefined,
    targetPlan: PlanLookupRow | null
) {
    if (!userRow) return null;
    const rowWithPlan = targetPlan
        ? mergePlanIntoRow(userRow, targetPlan, (await assignUserPlan(client, userRow.id, targetPlan)).periodEnd)
        : userRow;
    return mapUserPublicRow(rowWithPlan);
}

const router = Router();

router.use(authorize(['admin', 'regional_manager']));

function extractCreateUserData(body: Record<string, unknown>) {
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const rawFirst = body.firstName ?? body.first_name;
    const firstName = typeof rawFirst === 'string' ? rawFirst.trim() : '';
    const rawLast = body.lastName ?? body.last_name;
    const lastName = typeof rawLast === 'string' ? rawLast.trim() : '';
    const role = typeof body.role === 'string' ? body.role.trim() : 'extension_officer';
    const region = typeof body.region === 'string' && body.region.trim() ? body.region.trim() : null;
    const country = typeof body.country === 'string' && body.country.trim() ? body.country.trim() : defaultCountryName();
    const phone = typeof body.phone === 'string' && body.phone.trim() ? body.phone.trim() : null;

    const safeRole = role.toLowerCase();
    const normalizedRole = ALLOWED_ROLES.includes(safeRole) ? safeRole : 'extension_officer';

    return { email, password, firstName, lastName, normalizedRole, region, country, phone };
}

function isMissingColumnError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const e = err as { message?: string; code?: string };
    return Boolean(
        e.message?.includes('country') ||
        e.message?.includes('last_login_at') ||
        e.message?.includes('is_system_admin') ||
        e.message?.includes('manager_id') ||
        e.code === '42703'
    );
}

const USER_UPDATE_FIELD_MAP: Record<string, string> = {
    first_name: 'first_name',
    firstName: 'first_name',
    last_name: 'last_name',
    lastName: 'last_name',
    region: 'region',
    country: 'country',
    phone: 'phone',
    is_active: 'is_active',
    isActive: 'is_active',
    role: 'role',
    manager_id: 'manager_id',
    managerId: 'manager_id',
};

const ALLOWED_ROLES = ['farmer', 'extension_officer', 'regional_manager', 'admin'];

const SYSTEM_ADMIN_REQUIRED_CODE = 'SYSTEM_ADMIN_REQUIRED';
const LAST_SYSTEM_ADMIN_CODE = 'LAST_SYSTEM_ADMIN';

interface UserGuardRow {
    id: string;
    role: string | null;
    is_active: boolean | null;
    is_system_admin: boolean | null;
    tenant_id: string | null;
    is_demo: boolean | null;
}

interface GuardFailure {
    status: number;
    error: string;
    code: string;
}

class UserMutationRefusal extends Error {
    constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

async function lockMutationScope(client: PoolClient, req: Request, id: string, managerId: unknown) {
    if (!req.user?.userId || req.user.role !== 'admin' || req.user.isDemo) {
        throw new UserMutationRefusal(403, 'User access denied');
    }
    // Serialize the last-admin invariant across all user update/delete requests.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('ag:user-admin-mutations:v1'))");
    const ids = [...new Set([req.user.userId, id, ...(typeof managerId === 'string' && UUID_RE.test(managerId) ? [managerId] : [])])].sort();
    const { rows } = await txQuery<UserGuardRow>(client,
        'SELECT id, role, is_active, is_system_admin, tenant_id, is_demo FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
        [ids]);
    const actor = rows.find(row => row.id === req.user?.userId);
    if (!actor || actor.role !== 'admin' || actor.is_active !== true || actor.is_demo) {
        throw new UserMutationRefusal(403, 'User access denied');
    }
    const target = rows.find(row => row.id === id);
    const system = actor.is_system_admin === true;
    if (!target || (!system && (!actor.tenant_id || target.tenant_id !== actor.tenant_id || target.is_demo))) {
        throw new UserMutationRefusal(404, 'User not found');
    }
    return { target, system, manager: rows.find(row => row.id === managerId) };
}

async function actorIsSystemAdmin(req: Request): Promise<boolean> {
    const userId = req.user?.userId;
    return userId ? isSystemAdminUser(userId) : false;
}

/** Current account and target scope are evaluated in the same SQL snapshot.
 * Platform-wide visibility is reserved for active non-demo system admins.
 * Tenant admins cannot see orphan accounts or staff of another organisation.
 */
function directoryScope(req: Request): { sql: string; params: unknown[] } {
    return {
        sql: `EXISTS (
            SELECT 1 FROM users directory_actor
            WHERE directory_actor.id = $2
              AND directory_actor.role = $3
              AND directory_actor.is_active = true
              AND COALESCE(directory_actor.is_demo, false) = false
              AND $4::boolean = false
              AND (
                (directory_actor.role = 'admin' AND directory_actor.is_system_admin = true)
                OR (
                    users.tenant_id = directory_actor.tenant_id
                    AND COALESCE(users.is_demo, false) = false
                    AND (
                        directory_actor.role = 'admin'
                        OR (directory_actor.role = 'regional_manager' AND
                            directory_actor.region IS NOT NULL AND directory_actor.region <> '' AND
                            users.region = directory_actor.region)
                    )
                )
              )
        )`,
        params: [req.user?.userId ?? null, req.user?.role ?? null, Boolean(req.user?.isDemo)],
    };
}

/**
 * Upgrading or downgrading an account by hand (no payment) is reserved for the
 * system administrator. Returns the refusal to send, or null when allowed.
 */
async function manualPlanChangeRefusal(req: Request, body: Record<string, unknown>): Promise<GuardFailure | null> {
    if (!extractOptionalPlanId(body).provided) return null;
    if (await actorIsSystemAdmin(req)) return null;
    return {
        status: 403,
        error: 'Only a system administrator can change a subscription plan manually',
        code: SYSTEM_ADMIN_REQUIRED_CODE,
    };
}

/**
 * Only a system administrator may create an administrator, promote someone to
 * administrator, or change a system-administrator account. The last active
 * system administrator can never be demoted or deactivated, whatever the
 * actor's flag says.
 */
async function validateSystemAdminChange(
    target: UserGuardRow,
    safeUpdates: Record<string, unknown>,
    actorHasFlag: boolean,
    client: PoolClient,
): Promise<GuardFailure | null> {
    const requestedRole = typeof safeUpdates.role === 'string' ? safeUpdates.role.toLowerCase() : null;
    const requestedIsActive = typeof safeUpdates.is_active === 'boolean' ? safeUpdates.is_active : null;

    if (!actorHasFlag) {
        if (target.is_system_admin === true) {
            return {
                status: 403,
                error: 'Only a system administrator can modify a system administrator account',
                code: SYSTEM_ADMIN_REQUIRED_CODE,
            };
        }
        if (requestedRole === 'admin') {
            return {
                status: 403,
                error: 'Only a system administrator can promote a user to administrator',
                code: SYSTEM_ADMIN_REQUIRED_CODE,
            };
        }
        return null;
    }

    if (target.is_system_admin !== true) return null;
    const demoting = requestedRole !== null && requestedRole !== 'admin';
    const deactivating = requestedIsActive === false;
    if (!demoting && !deactivating) return null;
    // An already-inactive account cannot take the last seat away.
    if (target.is_active === false) return null;
    const { rows } = await txQuery<{ total: number }>(client, `SELECT COUNT(*)::int AS total FROM users WHERE role = 'admin' AND is_system_admin = true AND is_active = true AND COALESCE(is_demo, false) = false`);
    if (Number(rows[0]?.total ?? 0) <= 1) {
        return {
            status: 400,
            error: 'The last active system administrator cannot be demoted or deactivated',
            code: LAST_SYSTEM_ADMIN_CODE,
        };
    }
    return null;
}

/**
 * Validates role/activation updates in place. Returns an error message, or
 * null when the updates are acceptable.
 */
function validateSensitiveUserUpdates(
    safeUpdates: Record<string, unknown>,
    targetUserId: string,
    actingUserId: string | undefined
): string | null {
    if (safeUpdates.is_active !== undefined && typeof safeUpdates.is_active !== 'boolean') {
        return 'isActive must be a boolean';
    }
    if (safeUpdates.role !== undefined) {
        const role = typeof safeUpdates.role === 'string' ? safeUpdates.role.trim().toLowerCase() : '';
        if (!ALLOWED_ROLES.includes(role)) {
            return 'Invalid role';
        }
        safeUpdates.role = role;
        // An admin must not be able to demote themselves out of the last admin
        // seat mid-session; more importantly, self-demotion while holding a
        // still-valid admin JWT is confusing — require a second admin.
        if (actingUserId === targetUserId && role !== 'admin') {
            return 'Admins cannot change their own role';
        }
    }
    return null;
}

function extractSafeUserUpdates(body: Record<string, unknown>): Record<string, unknown> {
    const safeUpdates: Record<string, unknown> = {};
    for (const [key, col] of Object.entries(USER_UPDATE_FIELD_MAP)) {
        if (body[key] !== undefined && safeUpdates[col] === undefined) {
            safeUpdates[col] = body[key];
        }
    }
    return safeUpdates;
}

async function executeUserUpdate(
    client: PoolClient,
    id: string,
    safeUpdates: Record<string, unknown>
): Promise<UserPublicRow[]> {
    const allKeys = Object.keys(safeUpdates);
    const buildUpdateCte = (keys: string[], legacySchema: boolean) => `
        WITH updated AS (
            UPDATE users SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}
            WHERE id = $${keys.length + 1}
            RETURNING ${buildUserColumns({ legacySchema })}
        )
        SELECT updated.*, ${SUBSCRIPTION_SELECT_COLUMNS}
        FROM updated
        ${buildSubscriptionJoin('updated')}`;

    const fallbackKeys = allKeys.filter(k => k !== 'country');
    return runWithColumnFallback(
        client,
        () =>
            txQuery<UserPublicRow>(
                client,
                buildUpdateCte(allKeys, false),
                Object.values(safeUpdates).concat(id)
            ),
        () =>
            txQuery<UserPublicRow>(
                client,
                buildUpdateCte(fallbackKeys, true),
                fallbackKeys.map(k => safeUpdates[k]).concat(id)
            )
    );
}

/** Manager assignment cannot grant membership or link across tenants. */
function validateManagerLink(managerId: unknown, targetRole: string | null, target: UserGuardRow, manager?: UserGuardRow): string | null {
    if (managerId === undefined || managerId === null) return null;
    if (typeof managerId !== 'string' || !UUID_RE.test(managerId)) return 'managerId must be a user id or null';
    if (targetRole !== 'extension_officer') return 'Only extension officers report to a regional manager';
    if (!manager || manager.role !== 'regional_manager' || manager.is_active !== true || manager.is_demo ||
        !target.tenant_id || manager.tenant_id !== target.tenant_id || target.is_demo) {
        return 'managerId must reference an active regional manager in the same organisation';
    }
    return null;
}

async function enforceMutationPolicy(client: PoolClient, req: Request, id: string, updates: Record<string, unknown>, plan: PlanLookupRow | null): Promise<void> {
    const { target, system, manager } = await lockMutationScope(client, req, id, updates.manager_id);
    if (plan && !system) throw new UserMutationRefusal(403, 'Only a system administrator can change a subscription plan manually', SYSTEM_ADMIN_REQUIRED_CODE);
    const guard = await validateSystemAdminChange(target, updates, system, client);
    if (guard) throw new UserMutationRefusal(guard.status, guard.error, guard.code);
    const role = typeof updates.role === 'string' ? updates.role : target.role;
    const managerError = validateManagerLink(updates.manager_id, role, target, manager);
    if (managerError) throw new UserMutationRefusal(400, managerError);
    if (updates.role !== undefined && role !== 'extension_officer') updates.manager_id = null;
}

async function fetchUserRowForPlanUpdate(client: PoolClient, id: string): Promise<UserPublicRow[]> {
    const buildSelectCte = (legacySchema: boolean) => `
        WITH target AS (
            SELECT ${buildUserColumns({ legacySchema })}
            FROM users WHERE id = $1
        )
        SELECT target.*, ${SUBSCRIPTION_SELECT_COLUMNS}
        FROM target
        ${buildSubscriptionJoin('target')}`;

    return runWithColumnFallback(
        client,
        () => txQuery<UserPublicRow>(client, buildSelectCte(false), [id]),
        () => txQuery<UserPublicRow>(client, buildSelectCte(true), [id])
    );
}

/**
 * GET /api/users — list users (admin-only).
 */
router.get('/', validateRecordScope, async (req: Request, res: Response) => {
    try {
        const pool = getPool();
        if (!pool) {
            return res.status(503).json({ success: false, error: 'Database unavailable' });
        }

        let rows: UserPublicRow[] = [];
        const dataset = req.query.dataset === 'demo';
        const scope = directoryScope(req);
        const listParams = [dataset, ...scope.params];
        const listQuery = (legacySchema: boolean) =>
            buildUserSubscriptionSelect({
                source: 'users',
                legacySchema,
                where: `COALESCE(is_demo, false) = $1 AND ${scope.sql}`,
                orderBy: 'users.created_at DESC',
            });

        try {
            const queryRes = await query<UserPublicRow>(listQuery(false), listParams);
            rows = queryRes.rows || [];
        } catch (dbErr: unknown) {
            if (isMissingColumnError(dbErr)) {
                logger.warn('users table lacks country or last_login_at column; selecting fallback');
                const fallbackRes = await query<UserPublicRow>(listQuery(true), listParams);
                rows = fallbackRes.rows || [];
            } else {
                throw dbErr;
            }
        }
        return res.json({ success: true, data: mapUserPublicRows(rows || []) });
    } catch (error) {
        logger.error('Failed to fetch users:', error);
        return safeError(res, 500, 'Failed to fetch users');
    }
});

/**
 * GET /api/users/:id — fetch a single user (admin-only).
 */
router.get('/:id', async (req: Request, res: Response) => {
    try {
        const id = req.params.id;
        if (!id) {
            return res.status(400).json({ success: false, error: 'User id is required' });
        }

        const pool = getPool();
        if (!pool) {
            return res.status(503).json({ success: false, error: 'Database unavailable' });
        }

        let rows: UserPublicRow[] = [];
        // Report out-of-scope staff as absent, without disclosing existence.
        const scope = directoryScope(req);
        const detailWhere = `users.id = $1 AND ${scope.sql}`;
        const detailParams = [id, ...scope.params];
        const detailQuery = (legacySchema: boolean) =>
            buildUserSubscriptionSelect({ source: 'users', legacySchema, where: detailWhere });

        try {
            const queryRes = await query<UserPublicRow>(detailQuery(false), detailParams);
            rows = queryRes.rows || [];
        } catch (dbErr: unknown) {
            if (isMissingColumnError(dbErr)) {
                logger.warn('users table lacks country or last_login_at column; selecting fallback');
                const fallbackRes = await query<UserPublicRow>(detailQuery(true), detailParams);
                rows = fallbackRes.rows || [];
            } else {
                throw dbErr;
            }
        }

        if (rows.length === 0) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        const user = rows[0];
        return res.json({ success: true, data: user ? mapUserPublicRow(user) : null });
    } catch (error) {
        logger.error('Failed to fetch user:', error);
        return safeError(res, 500, 'Failed to fetch user');
    }
});

function hasRequiredCreateFields(data: ReturnType<typeof extractCreateUserData>): boolean {
    return Boolean(data.email && data.password && data.firstName && data.lastName);
}

async function insertUserWithFallback(
    client: PoolClient,
    data: ReturnType<typeof extractCreateUserData>,
    passwordHash: string,
    tenantId: string | null,
): Promise<UserPublicRow[]> {
    return runWithColumnFallback(
        client,
        () =>
            txQuery<UserPublicRow>(
                client,
                `INSERT INTO users (email, password_hash, first_name, last_name, role, region, country, phone, is_active, tenant_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9)
                 ON CONFLICT (email) DO NOTHING
                 RETURNING ${buildUserColumns({ includeDemoFlag: false })}`,
                [data.email, passwordHash, data.firstName, data.lastName, data.normalizedRole, data.region, data.country, data.phone, tenantId]
            ),
        () =>
            txQuery<UserPublicRow>(
                client,
                `INSERT INTO users (email, password_hash, first_name, last_name, role, region, phone, is_active, tenant_id)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8)
                 ON CONFLICT (email) DO NOTHING
                 RETURNING ${buildUserColumns({ includeDemoFlag: false, legacySchema: true })}`,
                [data.email, passwordHash, data.firstName, data.lastName, data.normalizedRole, data.region, data.phone, tenantId]
            )
    );
}

async function createUserInTransaction(
    req: Request,
    data: ReturnType<typeof extractCreateUserData>,
    passwordHash: string,
    targetPlan: PlanLookupRow | null
) {
    return withTransaction(async client => {
        const actorId = req.user?.userId;
        if (!actorId || req.user?.role !== 'admin' || req.user.isDemo) {
            throw new UserMutationRefusal(403, 'User access denied');
        }
        const { rows: actors } = await txQuery<UserGuardRow>(client,
            'SELECT id, role, is_active, is_system_admin, tenant_id, is_demo FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
            [[actorId]]);
        const actor = actors[0];
        if (!actor || actor.role !== 'admin' || actor.is_active !== true || actor.is_demo) {
            throw new UserMutationRefusal(403, 'User access denied');
        }
        if ((data.normalizedRole === 'admin' || targetPlan) && actor.is_system_admin !== true) {
            throw new UserMutationRefusal(403, 'Only a system administrator can perform this provisioning operation', SYSTEM_ADMIN_REQUIRED_CODE);
        }
        if (!actor.tenant_id && actor.is_system_admin !== true) {
            throw new UserMutationRefusal(403, 'Organisation membership required');
        }
        const rows = await insertUserWithFallback(client, data, passwordHash, actor.tenant_id);
        if (rows.length === 0) return null;
        return finalizeUserWithPlan(client, rows[0], targetPlan);
    });
}

function validatePutPayload(
    safeUpdates: Record<string, unknown>,
    planResolution: { provided: boolean; error?: string },
    targetUserId: string,
    actingUserId: string | undefined
): string | null {
    if (planResolution.error) {
        return planResolution.error;
    }
    if (Object.keys(safeUpdates).length === 0 && !planResolution.provided) {
        return 'No valid updates supplied';
    }
    return validateSensitiveUserUpdates(safeUpdates, targetUserId, actingUserId);
}

async function applyUserUpdateOrFetch(
    client: PoolClient,
    id: string,
    safeUpdates: Record<string, unknown>
): Promise<UserPublicRow[]> {
    if (Object.keys(safeUpdates).length === 0) {
        return fetchUserRowForPlanUpdate(client, id);
    }
    safeUpdates.updated_at = new Date();
    return executeUserUpdate(client, id, safeUpdates);
}

interface UserUpdateTransactionResult {
    dto: ReturnType<typeof mapUserPublicRow>;
    revokedTokenHashes: string[];
}

async function updateUserInTransaction(
    req: Request,
    id: string,
    safeUpdates: Record<string, unknown>,
    targetPlan: PlanLookupRow | null,
    shouldRevokeSessions: boolean
): Promise<UserUpdateTransactionResult | null> {
    return withTransaction(async client => {
        // Acquire the per-user session advisory lock before touching `users`
        // (matching login/mfa/refresh/password lock order) so a concurrent
        // `/auth/refresh` cannot read the uncommitted pre-revocation session
        // and mint a surviving former-role token.
        if (shouldRevokeSessions) {
            await acquireUserSessionLock(client, id);
        }
        await enforceMutationPolicy(client, req, id, safeUpdates, targetPlan);
        const rows = await applyUserUpdateOrFetch(client, id, safeUpdates);
        if (rows.length === 0) return null;
        const dto = await finalizeUserWithPlan(client, rows[0], targetPlan);
        if (!dto) return null;

        // Roles are embedded in the JWT, so revoke existing sessions inside the
        // same transaction whenever role or activation changes. A session UPDATE
        // failure rolls back the role/activation change instead of leaving old
        // tokens valid under a former role.
        const revokedTokenHashes = shouldRevokeSessions
            ? (await revokeAllUserSessionsInTransaction(client, id)).tokenHashes
            : [];

        return { dto, revokedTokenHashes };
    });
}

function handleUserMutationError(
    res: Response,
    error: unknown,
    logContext: string,
    fallbackMessage: string
) {
    if (error instanceof UserMutationRefusal) {
        return res.status(error.status).json({ success: false, error: error.message, errorCode: error.code });
    }
    if (error instanceof PlanAssignmentConflictError) {
        return res.status(409).json({ success: false, error: error.message });
    }
    logger.error(logContext, error);
    return safeError(res, 500, fallbackMessage);
}

/**
 * POST /api/users — create a user.
 */
router.post('/', authorize(['admin']), async (req: Request, res: Response) => {
    try {
        const pool = getPool();
        if (!pool) {
            return res.status(503).json({ success: false, error: 'Database unavailable' });
        }

        const body = (req.body || {}) as Record<string, unknown>;
        const data = extractCreateUserData(body);
        if (!hasRequiredCreateFields(data)) {
            return res.status(400).json({
                success: false,
                error: 'email, password, first name and last name are required',
            });
        }

        // `authorize(['admin'])` only proves the caller is an admin. Minting
        // another admin is reserved for the system administrator.
        if (data.normalizedRole === 'admin' && !(await actorIsSystemAdmin(req))) {
            return res.status(403).json({
                success: false,
                error: 'Only a system administrator can create administrator accounts',
                errorCode: SYSTEM_ADMIN_REQUIRED_CODE,
            });
        }

        const planRefusal = await manualPlanChangeRefusal(req, body);
        if (planRefusal) {
            return res.status(planRefusal.status).json({ success: false, error: planRefusal.error, errorCode: planRefusal.code });
        }

        const planResolution = await resolveRequestedPlan(body);
        if (planResolution.error) {
            return res.status(400).json({ success: false, error: planResolution.error });
        }

        const passwordHash = await bcrypt.hash(data.password, 10);
        const dto = await createUserInTransaction(req, data, passwordHash, planResolution.plan);
        if (!dto) {
            return res.status(409).json({ success: false, error: 'Email already registered' });
        }
        return res.status(201).json({ success: true, data: dto });
    } catch (error) {
        return handleUserMutationError(res, error, 'Failed to create user:', 'Failed to create user');
    }
});

/**
 * PUT /api/users/:id — update a user.
 */
router.put('/:id', authorize(['admin']), async (req: Request, res: Response) => {
    try {
        const id = req.params.id;
        if (!id) {
            return res.status(400).json({ success: false, error: 'User id is required' });
        }

        const pool = getPool();
        if (!pool) {
            return res.status(503).json({ success: false, error: 'Database unavailable' });
        }

        const updates = (req.body || {}) as Record<string, unknown>;
        const planRefusal = await manualPlanChangeRefusal(req, updates);
        if (planRefusal) {
            return res.status(planRefusal.status).json({ success: false, error: planRefusal.error, errorCode: planRefusal.code });
        }
        const safeUpdates = extractSafeUserUpdates(updates);
        const planResolution = await resolveRequestedPlan(updates);

        const payloadError = validatePutPayload(safeUpdates, planResolution, id, req.user?.userId);
        if (payloadError) {
            return res.status(400).json({ success: false, error: payloadError });
        }

        const shouldRevokeSessions = safeUpdates.is_active !== undefined || safeUpdates.role !== undefined;
        const result = await updateUserInTransaction(
            req,
            id,
            safeUpdates,
            planResolution.plan,
            shouldRevokeSessions
        );
        if (!result) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        // Publish to local/Redis revocation caches strictly post-commit so a
        // rolled-back transaction never poisons active sessions.
        if (result.revokedTokenHashes.length > 0) {
            publishSessionRevocations(result.revokedTokenHashes);
        }

        return res.json({ success: true, data: result.dto });
    } catch (error) {
        return handleUserMutationError(res, error, 'Failed to update user:', 'Failed to update user');
    }
});

/**
 * DELETE /api/users/:id — soft-delete a user.
 */
router.delete('/:id', authorize(['admin']), async (req: Request, res: Response) => {
    try {
        const id = req.params.id;
        if (!id) {
            return res.status(400).json({ success: false, error: 'User id is required' });
        }

        const pool = getPool();
        if (!pool) {
            return res.status(503).json({ success: false, error: 'Database unavailable' });
        }

        const result = await updateUserInTransaction(req, id, { is_active: false }, null, true);
        if (!result) return res.status(404).json({ success: false, error: 'User not found' });
        if (result.revokedTokenHashes.length > 0) publishSessionRevocations(result.revokedTokenHashes);
        return res.json({ success: true });
    } catch (error) {
        return handleUserMutationError(res, error, 'Failed to deactivate user:', 'Failed to deactivate user');
    }
});

/**
 * GET /api/users/role/:role — list users by role (used by officer routing).
 */
router.get('/role/:role', async (req: Request, res: Response) => {
    try {
        const role = req.params.role;
        if (!role) {
            return res.status(400).json({ success: false, error: 'role is required' });
        }

        const pool = getPool();
        if (!pool) {
            return res.status(503).json({ success: false, error: 'Database unavailable' });
        }

        // Officer pickers for a regional manager must not offer staff from
        // another region.
        const scope = directoryScope(req);
        const { rows } = await query<UserRow>(
            // Pickers (e.g. assigning a farmer to an officer) never offer demo accounts:
            // a real farmer assigned to the demo officer would be visible to the public demo session.
            `SELECT * FROM users WHERE role = $1 AND is_active = true AND ${demoSql('users')}
             AND ${scope.sql} ORDER BY first_name`,
            [role, ...scope.params]
        );

        return res.json({ success: true, data: mapUserRows(rows) });
    } catch (error) {
        logger.error('Failed to list users by role:', error);
        return safeError(res, 500, 'Failed to list users by role');
    }
});

export default router;
