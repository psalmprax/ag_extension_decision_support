import { officersToTell, type AudienceOfficer } from '@/services/alerts/alertAudience';

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const officers: AudienceOfficer[] = [
    { id: 'nakuru', region: 'Rift Valley', tenant_id: ORG },
    { id: 'mzuzu', region: 'Northern Region', tenant_id: ORG },
    { id: 'other-org-same-region', region: 'Rift Valley', tenant_id: OTHER_ORG },
    { id: 'no-org', region: 'Rift Valley', tenant_id: null },
];
const told = (alert: Parameters<typeof officersToTell>[0], assigned: string[] = []) =>
    officersToTell(alert, officers, assigned).map(officer => officer.id);

describe('which officers the alert worker tells about a new alert', () => {
    it('tells the officers of its place in its own organisation, never another organisation with a region of the same name', () => {
        expect(told({ tenant_id: ORG, location: 'Rift Valley', affected_farmers: [] })).toEqual(['nakuru']);
        expect(told({ tenant_id: ORG, location: 'All', affected_farmers: null })).toEqual(['nakuru', 'mzuzu']);
    });

    it('tells the officers of the farmers it names, wherever their region', () => {
        expect(told({ tenant_id: ORG, location: 'E2E access check', affected_farmers: ['farmer-1'] }, ['nakuru'])).toEqual(['nakuru']);
    });

    it('tells every officer of the organisation about a broadcast, and only the named farmers\' officers when there is no place', () => {
        expect(told({ tenant_id: ORG, location: null, affected_farmers: [] })).toEqual(['nakuru', 'mzuzu']);
        // It once told every officer there is, in every organisation.
        expect(told({ tenant_id: ORG, location: null, affected_farmers: ['farmer-1'] }, ['nakuru'])).toEqual(['nakuru']);
    });

    it('tells no one but the named farmers\' officers about an alert of no organisation', () => {
        expect(told({ tenant_id: null, location: 'Rift Valley', affected_farmers: [] })).toEqual([]);
        expect(told({ tenant_id: null, location: null, affected_farmers: ['farmer-1'] }, ['mzuzu'])).toEqual(['mzuzu']);
    });
});
