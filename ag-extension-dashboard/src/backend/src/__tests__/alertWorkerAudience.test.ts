jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/services/notificationService', () => ({ notificationService: { send: jest.fn().mockResolvedValue(true) } }));
jest.mock('@/services/leaderElection', () => ({ runIfLeader: jest.fn() }));
jest.mock('@/services/alerts/weatherAlerts', () => ({ checkSevereWeather: jest.fn() }));
jest.mock('@/services/alerts/farmerAlertDelivery', () => ({ deliverFarmerAlerts: jest.fn() }));
jest.mock('@/services/alerts/officerDigest', () => ({ sendOfficerDigests: jest.fn() }));
jest.mock('@/services/alerts/harvestRainAlerts', () => ({ checkHarvestRain: jest.fn() }));
jest.mock('@/services/alerts/cropStressAlerts', () => ({ checkCropStress: jest.fn() }));
jest.mock('@/services/alerts/outbreakAlerts', () => ({ checkOutbreakSpread: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

import { query } from '@/services/databaseService';
import { notificationService } from '@/services/notificationService';
import { checkDiseaseAlerts } from '@/workers/alertWorker';

const ALERT = {
    id: 'alert-1', type: 'weather', severity: 'high', title: 'Heavy rain forecast for Nakuru', description: 'About 40 mm of rain.',
    location: 'Rift Valley', affected_farmers: ['farmer-1'], tenant_id: 'org-1',
};

describe('the alert worker tells only the officers an alert concerns', () => {
    beforeEach(() => jest.clearAllMocks());

    it('tells the officers of its place in its organisation and of the farmer it names, never another organisation\'s, on real accounts only', async () => {
        const officerQueries: string[] = [];
        jest.mocked(query).mockImplementation((async (sql: string) => {
            const text = String(sql);
            if (text.includes('alert_notification_sent IS NULL')) return { rows: [ALERT] };
            if (text.includes("role = 'extension_officer'")) {
                officerQueries.push(text);
                return {
                    rows: [
                        { id: 'nakuru', region: 'Rift Valley', tenant_id: 'org-1' },
                        { id: 'mzuzu', region: 'Northern Region', tenant_id: 'org-1' },
                        { id: 'other-org', region: 'Rift Valley', tenant_id: 'org-2' },
                    ],
                };
            }
            if (text.includes('SELECT DISTINCT assigned_officer_id')) return { rows: [{ officer_id: 'mzuzu' }] };
            return { rows: [] };
        }) as unknown as typeof query);

        await checkDiseaseAlerts();

        const told = jest.mocked(notificationService.send).mock.calls.map(([payload]) => payload.userId).sort();
        expect(told).toEqual(['mzuzu', 'nakuru']);
        expect(officerQueries[0]).toContain('COALESCE(is_demo, false) = false');
        expect(jest.mocked(query).mock.calls.some(([sql]) => String(sql).includes('UPDATE alerts SET alert_notification_sent = TRUE'))).toBe(true);
    });
});
