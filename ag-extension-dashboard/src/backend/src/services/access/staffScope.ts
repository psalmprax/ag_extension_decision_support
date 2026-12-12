import { query } from '@/services/databaseService';
import { demoSql, viewerIsDemo } from '@/services/demoScope';
import type { ScopePrincipal } from './farmerScope';

/**
 * The region and organisation a manager's or officer's staff scope rests on, read once, so a
 * cached response and the query behind it rest on the same values. An account that is switched
 * off has no organisation here, as in the query.
 */
export interface StaffScopeBasis {
    region: string | null;
    tenantId: string | null;
}

/** Reads the basis of a manager's or officer's staff scope; null for anyone else (no basis needed). */
export async function resolveStaffScopeBasis(viewer: ScopePrincipal): Promise<StaffScopeBasis | null> {
    if (viewer.role !== 'regional_manager' && viewer.role !== 'extension_officer') return null;
    const { rows } = await query<{ region: string | null; tenant_id: string | null; is_active: boolean | null }>(
        'SELECT region, tenant_id, is_active FROM users WHERE id = $1',
        [viewer.userId],
    );
    const me = rows[0];
    return { region: me?.region ?? null, tenantId: me?.is_active === true ? me.tenant_id : null };
}

/**
 * The one rule for which staff accounts a person may see named, with their figures (the officer
 * leaderboard, per-officer analytics), as SQL on a users table alias. It follows the farmer lists'
 * rule (farmerScope.ts): an administrator sees every officer; a regional manager or an officer sees
 * the staff of their own organisation and region; anyone else sees no one. Demo sessions see demo
 * accounts only and real accounts never see them. A manager or officer with no region or
 * organisation on record sees no one (NULL matches nothing): a region name is not unique to one
 * organisation. Parameters are numbered from `firstParam`. Given a `basis` (resolveStaffScopeBasis),
 * the region and organisation are bound from it instead of read again.
 */
export function staffScopeSql(viewer: ScopePrincipal, alias = 'u', firstParam = 1, basis?: StaffScopeBasis): { sql: string; params: unknown[] } {
    // demoSql refuses an alias that is not a plain SQL identifier, before it is used below.
    const conditions = [demoSql(alias, viewer)];
    const params: unknown[] = [];
    switch (viewer.role) {
        case 'admin':
            break;
        case 'regional_manager':
        case 'extension_officer': {
            if (basis) {
                params.push(basis.region);
                conditions.push(`${alias}.region = $${firstParam}`);
                if (!viewerIsDemo(viewer)) {
                    params.push(basis.tenantId);
                    conditions.push(`${alias}.tenant_id = $${firstParam + 1}`);
                }
                break;
            }
            params.push(viewer.userId);
            const me = `$${firstParam}`;
            conditions.push(`${alias}.region = (SELECT me_u.region FROM users me_u WHERE me_u.id = ${me})`);
            if (!viewerIsDemo(viewer)) {
                conditions.push(`${alias}.tenant_id = (SELECT me_u.tenant_id FROM users me_u WHERE me_u.id = ${me} AND me_u.is_active = true)`);
            }
            break;
        }
        default:
            conditions.push('FALSE');
    }
    return { sql: conditions.join(' AND '), params };
}

/**
 * Cache-key part for a response built with staffScopeSql: an administrator's view is shared,
 * everyone else's is their own. With the `basis` the response was built on, it also names that
 * region and organisation, so a move to another region never serves the old region's figures.
 */
export function staffScopeCacheKey(viewer: ScopePrincipal, basis?: StaffScopeBasis): string {
    if (viewer.role === 'admin') return `admin${viewerIsDemo(viewer) ? ':demo' : ''}`;
    const own = `${viewer.role}:${viewer.userId}`;
    // '%' alone is never an encoded value, so "none" cannot equal a region or organisation named '-'.
    const part = (value: string | null) => (value === null ? '%' : encodeURIComponent(value));
    return basis ? `${own}:${part(basis.region)}:${part(basis.tenantId)}` : own;
}
