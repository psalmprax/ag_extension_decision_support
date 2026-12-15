import type { PoolClient } from 'pg';
import { appendChainedAuditEntry } from '@/services/audit/auditChain';
import { withTransaction } from '@/services/databaseService';
import { acquireUserSessionLock, revokeAllUserSessionsInTransaction, publishSessionRevocations } from '@/services/sessionService';

export class MembershipApprovalError extends Error {
    constructor(readonly status: number, message: string) { super(message); }
}

export interface OfficerApproval {
    userId: string;
    tenantId: string;
    managerId: string;
}

interface LockedAccount {
    id: string;
    role: string;
    tenant_id: string | null;
    manager_id: string | null;
    region: string | null;
    is_active: boolean | null;
    is_demo: boolean;
    is_system_admin: boolean;
    email_verified: boolean;
}

function isActiveReal(account: LockedAccount | undefined): account is LockedAccount {
    return Boolean(account && account.is_active === true && account.is_demo === false);
}

function requireApprovalAccounts(rows: LockedAccount[], actorId: string, input: OfficerApproval): LockedAccount {
    const actor = rows.find(row => row.id === actorId);
    if (!isActiveReal(actor) || actor.role !== 'admin' || actor.is_system_admin !== true) {
        throw new MembershipApprovalError(403, 'Membership approval denied');
    }
    const target = rows.find(row => row.id === input.userId);
    if (!isActiveReal(target) || target.role !== 'extension_officer' || target.is_system_admin || !target.email_verified) {
        throw new MembershipApprovalError(409, 'Account is not eligible for officer onboarding');
    }
    if (target.tenant_id !== null || target.manager_id !== null) {
        throw new MembershipApprovalError(409, 'Account already has an affiliation; use a reviewed lifecycle operation');
    }
    const manager = rows.find(row => row.id === input.managerId);
    if (!isActiveReal(manager) || manager.role !== 'regional_manager' ||
        manager.tenant_id !== input.tenantId || !manager.region?.trim()) {
        throw new MembershipApprovalError(409, 'Manager must be active in the requested organisation with a region');
    }
    return manager;
}

async function approveInTransaction(client: PoolClient, actorId: string, input: OfficerApproval) {
    await acquireUserSessionLock(client, input.userId);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('ag:user-admin-mutations:v1'))");
    const ids = [...new Set([actorId, input.userId, input.managerId])].sort();
    const { rows } = await client.query<LockedAccount>(
        'SELECT id, role, tenant_id, manager_id, region, is_active, is_demo, is_system_admin, email_verified FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
        [ids],
    );
    const manager = requireApprovalAccounts(rows, actorId, input);
    const existing = await client.query('SELECT id FROM tenant_memberships WHERE user_id = $1 LIMIT 1', [input.userId]);
    if (existing.rows.length) throw new MembershipApprovalError(409, 'Existing membership requires reviewed reconciliation');
    const membership = await client.query<{ id: string }>(
        'INSERT INTO tenant_memberships (tenant_id, user_id, role) VALUES ($1, $2, $3) RETURNING id',
        [input.tenantId, input.userId, 'extension_officer'],
    );
    const membershipId = membership.rows[0]?.id;
    if (!membershipId) throw new Error('Membership insert did not return an id');
    const updated = await client.query(
        'UPDATE users SET tenant_id = $2, manager_id = $3, region = $4, updated_at = NOW() WHERE id = $1 AND tenant_id IS NULL AND manager_id IS NULL RETURNING id',
        [input.userId, input.tenantId, input.managerId, manager.region],
    );
    if (updated.rowCount !== 1) throw new MembershipApprovalError(409, 'Account affiliation changed');
    await client.query(
        'INSERT INTO analytics_events (event_type, user_id, metadata, created_at) VALUES ($1, $2, $3::jsonb, NOW())',
        ['tenant_membership_approved', actorId, JSON.stringify({ governance: true, subjectUserId: input.userId, tenantId: input.tenantId, managerId: input.managerId, membershipId })],
    );
    await appendChainedAuditEntry([
        actorId, 'admin', 'tenant_membership_approved', 'POST', '/api/v1/organizations/memberships/approve',
        'tenant_membership', membershipId, 201, null, null,
        JSON.stringify({ subjectUserId: input.userId, tenantId: input.tenantId, managerId: input.managerId }),
    ], client);
    const revoked = await revokeAllUserSessionsInTransaction(client, input.userId);
    return { membershipId, ...input, region: manager.region, tokenHashes: revoked.tokenHashes };
}

/** Approval of a verified, previously unassigned officer; never a transfer. */
export async function approveOfficerMembership(actorId: string, input: OfficerApproval) {
    const { tokenHashes, ...result } = await withTransaction(client => approveInTransaction(client, actorId, input));
    publishSessionRevocations(tokenHashes);
    return result;
}
