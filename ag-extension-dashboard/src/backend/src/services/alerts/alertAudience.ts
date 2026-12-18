/** An alert, as the alert worker reads it to tell officers about it. */
export interface AudienceAlert {
    tenant_id: string | null;
    location: string | null;
    affected_farmers: string[] | null;
}

/** An active extension officer. */
export interface AudienceOfficer {
    id: string;
    region: string | null;
    tenant_id: string | null;
}

/**
 * The officers to tell about a new alert: the officers of the farmers it names and, within the
 * alert's own organisation, the officers of its place ('All' for every one of them), or every
 * officer of the organisation for a broadcast (no place and no farmer named). An alert of no
 * organisation reaches only the officers of the farmers it names. A region name is not unique
 * to one organisation, so a matching place never reaches another organisation's officers, and
 * an alert naming farmers but no place no longer reaches every officer there is.
 */
export function officersToTell(alert: AudienceAlert, officers: AudienceOfficer[], officersOfNamedFarmers: string[]): AudienceOfficer[] {
    const namesFarmers = (alert.affected_farmers?.length ?? 0) > 0;
    return officers.filter(officer => {
        if (officersOfNamedFarmers.includes(officer.id)) return true;
        if (!alert.tenant_id || officer.tenant_id !== alert.tenant_id) return false;
        if (alert.location) return alert.location === 'All' || alert.location === officer.region;
        return !namesFarmers;
    });
}
