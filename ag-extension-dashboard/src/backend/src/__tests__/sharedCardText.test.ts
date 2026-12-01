import { sharedCardText, withSharedCard } from '@/services/chat/sharedCardText';
import type { SharedAlertCard, SharedCard } from '@/shared-api/chatShare';

const KENYA_EN = { language: 'en', country: 'Kenya' };
const KENYA_SW = { language: 'sw', country: 'Kenya' };

const alert = (overrides: Partial<SharedAlertCard>): SharedAlertCard => ({
    kind: 'alert', alertType: 'other', severity: 'medium', issuedAt: '2026-11-28T06:00:00Z', place: null, crop: null, disease: null,
    field: null, lessRain: false, date: null, harvestDate: null, condition: null, rainMm: null, headline: null, ...overrides,
});

describe('a shared card as text for SMS, WhatsApp and Telegram', () => {
    it('gives a check its cause, how sure, that it is unconfirmed, and holds back products', () => {
        const check: SharedCard = {
            kind: 'diagnosis', source: 'symptoms', crop: 'maize', cause: 'Maize streak virus', confidence: 0.7, health: 'diseased', stepKeys: [], checkedAt: '2026-12-01T10:00:00Z',
        };
        expect(sharedCardText(check, KENYA_EN)).toBe(
            'Symptom check of maize (Tue, 1 Dec): it may be Maize streak virus (70% sure). This is not confirmed yet.\nDo not buy or use any spray or fertilizer until we have talked.',
        );
        expect(sharedCardText({ ...check, source: 'photo', cause: null, crop: null }, KENYA_SW)).toMatch(/^Ukaguzi wa picha wa zao lako \(.+\): hakuna chanzo wazi kilichopatikana\.\nUsinunue/);
    });

    it('words alerts from their facts, in the farmer’s language', () => {
        expect(sharedCardText(alert({ alertType: 'crop_stress', crop: 'maize', field: 'North plot', lessRain: true }), KENYA_EN).split('\n')).toEqual([
            'Alert (Sat, 28 Nov):',
            'Satellite images show your field "North plot" (maize) was less green last month than usual for the time of year.',
            'Rain was also below average that month.',
        ]);
        expect(sharedCardText(alert({ alertType: 'harvest_rain', crop: 'beans', condition: 'Heavy rain', date: '2026-12-04', harvestDate: '2026-12-06', rainMm: 32 }), KENYA_SW).split('\n').slice(1)).toEqual([
            expect.stringMatching(/^[A-Z].* inatarajiwa .+, kabla ya mavuno yako ya beans .+\.$/),
            'Mvua mm 32',
        ]);
        expect(sharedCardText(alert({ headline: 'Check your maize this week' }), KENYA_EN)).toBe('Alert (Sat, 28 Nov):\nCheck your maize this week');
    });

    it('lists the forecast and the modelled soil, and says what is missing', () => {
        const conditions: SharedCard = {
            kind: 'conditions', place: 'Nakuru', builtAt: '2026-12-01T06:00:00Z', forecastSource: 'Open-Meteo',
            soil: { moisturePct: 28.8, temperatureC: 21.4, fetchedAt: '2026-12-01T06:00:00Z' },
            forecast: [{ date: '2026-12-01', condition: 'Light rain', minC: 14, maxC: 26, rainMm: 3 }],
        };
        expect(sharedCardText(conditions, KENYA_EN).split('\n')).toEqual([
            'Field conditions in Nakuru (Tue, 1 Dec):',
            expect.stringMatching(/^Tue, 1 Dec: light rain, 14°C–26°C, 3 mm rain$/),
            'Soil: 28.8% moisture, 21°C (estimates for your farm’s location, not measured on it).',
        ]);
        expect(sharedCardText({ ...conditions, forecast: [] }, { language: 'en', country: 'United States' })).toContain('Soil: 28.8% moisture, 71°F');
        expect(sharedCardText({ ...conditions, forecast: [], soil: null }, KENYA_EN)).toBe('Field conditions in Nakuru (Tue, 1 Dec):\nSome readings were not available.');
    });

    it('gives a visit its day and time, and a link for a shared place', () => {
        const visit: SharedCard = { kind: 'visit', scheduledAt: '2026-12-03T06:00:00Z', visitType: 'routine', status: 'scheduled', completedAt: null, followUpDate: '2026-12-17' };
        expect(sharedCardText(visit, KENYA_EN)).toMatch(/^Farm visit: Thu, 3 Dec, 09:00\.\nNext check: Thu, 17 Dec\.$/);
        expect(sharedCardText({ ...visit, status: 'cancelled' }, KENYA_EN)).toMatch(/^The farm visit on Thu, 3 Dec, 09:00 is cancelled\.$/);
        expect(sharedCardText({ kind: 'location', lat: -0.30312, lng: 36.08099, accuracyM: 9, sharedAt: '' }, KENYA_EN))
            .toBe('Location: https://www.openstreetmap.org/?mlat=-0.30312&mlon=36.08099#map=17/-0.30312/36.08099 (within about 9 m)');
    });

    it('gives an answer with its sources, and says when it is general guidance', () => {
        const answer: SharedCard = {
            kind: 'answer', from: 'knowledge', question: 'When should I top-dress maize?', answer: '**Top-dress** at knee height [1].',
            sources: [{ n: 1, title: 'Maize growing guide', url: null }], basis: 'sources', language: 'en', answeredAt: '',
        };
        expect(sharedCardText(answer, KENYA_EN)).toBe('When should I top-dress maize?\nTop-dress at knee height [1].\nSources: [1] Maize growing guide');
        expect(sharedCardText({ ...answer, sources: [], basis: 'general' }, KENYA_EN)).toMatch(/\nGeneral guidance, not checked against a source\.$/);
    });

    it("keeps the sender's words above the card, and drops the stand-in words", () => {
        const place: SharedCard = { kind: 'location', lat: 1, lng: 2, accuracyM: null, sharedAt: '' };
        expect(withSharedCard('Meet me here', place, KENYA_EN)).toBe('Meet me here\n\nLocation: https://www.openstreetmap.org/?mlat=1&mlon=2#map=17/1/2');
        expect(withSharedCard('Shared a place', place, KENYA_EN)).toBe('Location: https://www.openstreetmap.org/?mlat=1&mlon=2#map=17/1/2');
    });
});
