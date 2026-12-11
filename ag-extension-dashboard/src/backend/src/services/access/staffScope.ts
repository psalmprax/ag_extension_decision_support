import { demoSql, viewerIsDemo } from '@/services/demoScope';
import type { ScopePrincipal } from './farmerScope';

/**
 * The one rule for which staff accounts a person may see named, with their figures (the officer
 * leaderboard, per-officer analytics), as SQL on a users table alias. It follows the farmer lists'
 * rule (farmerScope.ts): an administrator sees every officer; a regional manager or an officer sees
 * the staff of their own organisation and region; anyone else sees no one. Demo sessions see demo
 * accounts only and real accounts never see them. A manager or officer with no region or
 * organisation on record sees no one (NULL matches nothing): a region name is not unique to one
 * organisation. Parameters are numbered from `firstParam`.
 */
export function staffScopeSql(viewer: ScopePrincipal, alias = 'u', firstParam = 1): { sql: string; params: unknown[] } {
    // demoSql refuses an alias that is not a plain SQL identifier, before it is used below.
    const conditions = [demoSql(alias, viewer)];
    const params: unknown[] = [];
    switch (viewer.role) {
        case 'admin':
            break;
        case 'regional_manager':
        case 'extension_officer': {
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
 * everyone else's is their own (it depends on their region and organisation).
 */
export function staffScopeCacheKey(viewer: ScopePrincipal): string {
    return viewer.role === 'admin' ? `admin${viewerIsDemo(viewer) ? ':demo' : ''}` : `${viewer.role}:${viewer.userId}`;
}
