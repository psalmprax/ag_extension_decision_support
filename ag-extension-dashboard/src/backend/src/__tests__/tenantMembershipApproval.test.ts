import { approveOfficerMembership, MembershipApprovalError } from '@/services/tenantMembershipApproval';
import { withTransaction } from '@/services/databaseService';
import { appendChainedAuditEntry } from '@/services/audit/auditChain';
import { acquireUserSessionLock, revokeAllUserSessionsInTransaction, publishSessionRevocations } from '@/services/sessionService';

jest.mock('@/services/databaseService', () => ({ withTransaction: jest.fn() }));
jest.mock('@/services/audit/auditChain', () => ({ appendChainedAuditEntry: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/services/sessionService', () => ({
    acquireUserSessionLock: jest.fn().mockResolvedValue(undefined),
    revokeAllUserSessionsInTransaction: jest.fn().mockResolvedValue({ tokenHashes: ['hash'], revokedCount: 1 }),
    publishSessionRevocations: jest.fn(),
}));

const query = jest.fn();
const input = { userId: 'officer', tenantId: 'tenant', managerId: 'manager' };
const actor = { id: 'root', role: 'admin', is_active: true, is_demo: false, is_system_admin: true, tenant_id: 'tenant', manager_id: null, email_verified: true };
const officer = { ...actor, id: 'officer', role: 'extension_officer', is_system_admin: false, tenant_id: null };
const manager = { ...actor, id: 'manager', role: 'regional_manager', is_system_admin: false, region: 'Central' };

function setup(rows = [actor, officer, manager], existing = false) {
    query.mockImplementation(async (sql: string) => {
        if (sql.includes('ORDER BY id FOR UPDATE')) return { rows };
        if (sql.includes('SELECT id FROM tenant_memberships')) return { rows: existing ? [{ id: 'old' }] : [] };
        if (sql.includes('INSERT INTO tenant_memberships')) return { rows: [{ id: 'new' }], rowCount: 1 };
        return { rows: [], rowCount: 1 };
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(withTransaction).mockImplementation(callback => callback({ query } as unknown as Parameters<typeof callback>[0]));
    setup();
});

it('approves explicitly, records governance evidence and revokes sessions before publishing cache invalidation', async () => {
    await expect(approveOfficerMembership('root', input)).resolves.toEqual({ ...input, membershipId: 'new', region: 'Central' });
    expect(acquireUserSessionLock).toHaveBeenCalledWith(expect.anything(), 'officer');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO tenant_memberships'), ['tenant', 'officer', 'extension_officer']);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('UPDATE users SET tenant_id'), ['officer', 'tenant', 'manager', 'Central']);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO analytics_events'), ['tenant_membership_approved', 'root', expect.stringContaining('"subjectUserId":"officer"')]);
    expect(appendChainedAuditEntry).toHaveBeenCalledWith(expect.arrayContaining(['root', 'tenant_membership_approved', 'new']), expect.anything());
    expect(revokeAllUserSessionsInTransaction).toHaveBeenCalledWith(expect.anything(), 'officer');
    expect(publishSessionRevocations).toHaveBeenCalledWith(['hash']);
});

it.each([
    ['ordinary admin', [{ ...actor, is_system_admin: false }, officer, manager], 403],
    ['inactive admin', [{ ...actor, is_active: false }, officer, manager], 403],
    ['unverified officer', [actor, { ...officer, email_verified: false }, manager], 409],
    ['already affiliated officer', [actor, { ...officer, tenant_id: 'other' }, manager], 409],
    ['cross-tenant manager', [actor, officer, { ...manager, tenant_id: 'other' }], 409],
    ['demo manager', [actor, officer, { ...manager, is_demo: true }], 409],
] as const)('rejects %s without writing membership', async (_label, rows, status) => {
    setup([...rows]);
    await expect(approveOfficerMembership('root', input)).rejects.toMatchObject({ status });
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO tenant_memberships'))).toBe(false);
    expect(publishSessionRevocations).not.toHaveBeenCalled();
});

it('rejects a conflicting historical membership', async () => {
    setup(undefined, true);
    await expect(approveOfficerMembership('root', input)).rejects.toBeInstanceOf(MembershipApprovalError);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO tenant_memberships'))).toBe(false);
});

it('does not publish session revocation after audit write failure', async () => {
    const original = query.getMockImplementation()!;
    query.mockImplementation(async (sql: string) => {
        if (sql.includes('INSERT INTO analytics_events')) throw new Error('audit unavailable');
        return original(sql);
    });
    await expect(approveOfficerMembership('root', input)).rejects.toThrow('audit unavailable');
    expect(revokeAllUserSessionsInTransaction).not.toHaveBeenCalled();
    expect(publishSessionRevocations).not.toHaveBeenCalled();
});

it('fails closed when the hash-chain append fails', async () => {
    jest.mocked(appendChainedAuditEntry).mockRejectedValueOnce(new Error('chain unavailable'));
    await expect(approveOfficerMembership('root', input)).rejects.toThrow('chain unavailable');
    expect(revokeAllUserSessionsInTransaction).not.toHaveBeenCalled();
    expect(publishSessionRevocations).not.toHaveBeenCalled();
});
