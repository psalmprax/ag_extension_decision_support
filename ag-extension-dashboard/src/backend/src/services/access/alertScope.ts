import { getPrincipalTenantId } from '@/services/dataGovernanceService';
import { farmerScopeSql, type ScopePrincipal } from '@/services/access/farmerScope';
import { viewerIsDemo } from '@/services/demoScope';

export interface AlertScope {
    /** Appended to a WHERE clause on the alerts table (not aliased); empty for an administrator. */
    clause: string;
    /** The alert's farmers this person may see, as a select expression, in the alert's order. */
    farmers: string;
    params: unknown[];
}

/**
 * Alerts in force, for lists: active, and not past an end date if they have one (a weather
 * alert ends the day after the day forecast). Resolving does not need this.
 */
export const ALERT_IN_FORCE = 'is_active = true AND (expires_at IS NULL OR expires_at > NOW())';

/** Most severe first (critical, high, medium, then anything else): severity sorts wrongly as text. */
export const ALERT_SEVERITY_ORDER = "CASE severity WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END";

/**
 * A portfolio farmer (outer alias f) is affected by an active alert only when named
 * in that alert in the same tenant, or by a real, same-tenant broadcast in their
 * region (or an organisation-wide broadcast). A region name alone is not identity.
 * The caller must independently restrict the outer farmer to the viewer's scope.
 */
export function portfolioFarmerAlertExists(viewer: ScopePrincipal | null): string {
    if (!viewer) return 'FALSE';
    const broadcast = viewerIsDemo(viewer) ? '' : `
        OR (COALESCE(cardinality(a.affected_farmers), 0) = 0
            AND a.tenant_id IS NOT NULL AND (a.location IS NULL OR a.location = f.region))`;
    return `EXISTS (SELECT 1 FROM alerts a
        WHERE ${ALERT_IN_FORCE}
          AND a.tenant_id IS NOT DISTINCT FROM f.tenant_id
          AND (f.id = ANY(a.affected_farmers)${broadcast}))`;
}


/**
 * The one rule for which alerts a person sees, and which of each alert's farmers, for every
 * list that shows alerts (the alerts list, the map, the officer's recommendations) and for
 * resolving one. An administrator sees every alert and every farmer it names. Anyone else
 * sees their organisation's alerts that name no farmer (broadcasts) and the alerts naming a
 * farmer they may see under the shared farmer rule (services/access/farmerScope: a manager
 * their region, an officer their farmers, a farmer themselves), with only those farmers
 * listed. So a manager never sees another region's alert, nor its farmers (the hourly weather
 * alerts name every farm in an area), and a farmer never sees another farmer. Staff with no
 * organisation on record get null (refused); a farmer with none still sees the alerts about
 * them. Demo sessions see no broadcasts: they see demo records only. Parameters are numbered
 * from `firstParam`.
 */
export async function alertScopeSql(principal: ScopePrincipal | null, firstParam = 1): Promise<AlertScope | null> {
    if (!principal) return null;
    if (principal.role === 'admin') return { clause: '', farmers: 'affected_farmers', params: [] };
    const tenantId = await getPrincipalTenantId(principal.userId);
    if (!tenantId && principal.role !== 'farmer') return null;
    const broadcasts = !viewerIsDemo(principal) && Boolean(tenantId);
    const scope = await farmerScopeSql(principal, 'scope_f', firstParam + (broadcasts ? 1 : 0));
    const visible = (id: string) => `EXISTS (SELECT 1 FROM farmers scope_f WHERE scope_f.id = ${id} AND scope_f.tenant_id IS NOT DISTINCT FROM alerts.tenant_id AND ${scope.sql})`;
    const naming = `EXISTS (SELECT 1 FROM unnest(affected_farmers) AS named(id) WHERE ${visible('named.id')})`;
    return {
        clause: broadcasts
            ? ` AND ((COALESCE(cardinality(affected_farmers), 0) = 0 AND tenant_id = $${firstParam}) OR ${naming})`
            : ` AND ${naming}`,
        farmers: `ARRAY(SELECT named.id FROM unnest(affected_farmers) WITH ORDINALITY AS named(id, position)`
            + ` WHERE ${visible('named.id')} ORDER BY named.position)`,
        params: broadcasts ? [tenantId, ...scope.params] : scope.params,
    };
}
