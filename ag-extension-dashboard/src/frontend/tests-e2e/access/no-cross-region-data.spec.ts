import { test, expect, type APIRequestContext } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { SEEDED, apiToken } from '../helpers/auth';
import { JOURNEY, apiAs, daysFromNow } from '../helpers/journey';

const routes = JSON.parse(readFileSync(new URL('./get-routes.json', import.meta.url), 'utf8')) as string[];

/**
 * Every list the API serves is called as people from the Mzuzu region (an officer, a
 * manager, a farmer), and no response may carry a Nakuru farmer's id, phone number or
 * name, nor the Nakuru officer's or manager's account id or name (a leaderboard, the
 * per-officer figures and the fraud alerts once named them to every region).
 * A Nakuru farmer must not see any other farmer either. The route list is generated from
 * the API itself (npm run routes:inventory), so a new route is checked from the day it
 * is added.
 */

/** Routes that act on GET (payment returns, webhooks) or need a query to mean anything. */
const NOT_CALLED = new Set([
  '/api/v1/billing/paypal/subscription-return',
  '/api/v1/billing/paypal/success',
  '/api/v1/billing/paypal/cancel',
  '/api/v1/channels/telegram/webhook',
]);

interface FarmerRow { id: string; phone?: string | null; firstName?: string; lastName?: string; locationLat?: number; locationLng?: number }

const digits = (phone?: string | null) => (phone ?? '').replace(/\D/g, '');

async function farmersOf(request: APIRequestContext, token: string): Promise<FarmerRow[]> {
  const res = await request.get('/api/v1/farmers?limit=500', { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { data?: FarmerRow[] | { farmers?: FarmerRow[] } };
  return Array.isArray(body.data) ? body.data : (body.data?.farmers ?? []);
}

/** The Nakuru officer's and manager's account ids and names, as leak markers. */
async function nakuruStaffMarkers(request: APIRequestContext): Promise<Map<string, string>> {
  const markers = new Map<string, string>();
  for (const [email, name] of [[SEEDED.officerNakuru, SEEDED.officerNakuruName], [SEEDED.managerNakuru.email, SEEDED.managerNakuru.name]]) {
    const me = await (await apiAs(request, email)).get('/api/v1/auth/me');
    expect(me.status()).toBe(200);
    markers.set(((await me.json()) as { data: { id: string } }).data.id, `account id of ${name}`);
    markers.set(name, `name of ${name}`);
  }
  return markers;
}

/**
 * The Nakuru officer completes a visit on a farm, standing on it, so the officer leaderboard,
 * the per-officer figures and the visit evidence of the fraud alerts all have a Nakuru officer
 * and farmer that a Mzuzu account could be shown.
 */
async function completeNakuruVisit(request: APIRequestContext, farmer: FarmerRow & { locationLat: number; locationLng: number }): Promise<void> {
  const officer = await apiAs(request, SEEDED.officerNakuru);
  const visitIds = async () =>
    ((await (await officer.get(`/api/v1/visits?farmerId=${farmer.id}&limit=500`)).json()) as { data: { visits: Array<{ id: string }> } }).data.visits.map(visit => visit.id);
  const before = new Set(await visitIds());
  const planned = await officer.post('/api/v1/visits', {
    farmer_id: farmer.id, visit_type: 'assessment', scheduled_at: `${daysFromNow(0).date}T08:00:00.000Z`, notes: 'Access check: a visit no Mzuzu account may see',
  });
  expect(planned.status(), await planned.text()).toBeLessThan(300);
  const visitId = (await visitIds()).find(id => !before.has(id));
  expect(visitId, 'the visit just planned').toBeTruthy();
  const done = await officer.patch(`/api/v1/visits/${visitId}`, {
    status: 'completed', completedAt: new Date().toISOString(), durationMinutes: 30, followUpRequired: false,
    outcomes: 'Scouted the maize; no fall armyworm found.',
    location: { latitude: farmer.locationLat, longitude: farmer.locationLng, accuracy: 15 },
  });
  expect(done.status(), await done.text()).toBeLessThan(300);
}

/**
 * Lines of the form "GET /route → found <marker>" for every leak in the caller's responses.
 * Routes about one farmer are asked about `someoneElse`, whom the caller may not see: any
 * answer other than a refusal or "not found" is a leak.
 */
async function leaksFor(request: APIRequestContext, token: string, markers: Map<string, string>, someoneElse: string): Promise<string[]> {
  const found: string[] = [];
  for (const template of routes) {
    if (NOT_CALLED.has(template)) continue;
    const aboutOneFarmer = template.includes(':');
    const route = template.replace(/:[A-Za-z]+/, someoneElse);
    const res = await request.get(route, { headers: { Authorization: `Bearer ${token}` }, timeout: 30_000 }).catch(() => null);
    if (!res) continue;
    if (aboutOneFarmer && res.status() < 300) {
      found.push(`GET ${template} → answered ${res.status()} about a farmer the caller may not see`);
      continue;
    }
    if (res.status() >= 300) continue;
    const text = await res.text().catch(() => '');
    for (const [marker, label] of markers) {
      if (text.includes(marker)) found.push(`GET ${route} → ${label}`);
    }
  }
  return found;
}

test.describe('no list shows another region’s or another farmer’s data', () => {
  test.describe.configure({ timeout: 600_000 });

  let nakuru: FarmerRow[] = [];
  let nakuruStaff = new Map<string, string>();

  test.beforeAll(async ({ request }) => {
    nakuru = await farmersOf(request, await apiToken(request, SEEDED.officerNakuru));
    expect(nakuru.length, 'the Nakuru officer has farmers to compare against').toBeGreaterThan(0);
    const mapped = nakuru.find((farmer): farmer is FarmerRow & { locationLat: number; locationLng: number } =>
      typeof farmer.locationLat === 'number' && typeof farmer.locationLng === 'number');
    expect(mapped, 'a Nakuru farm with a position').toBeTruthy();
    await completeNakuruVisit(request, mapped!);
    nakuruStaff = await nakuruStaffMarkers(request);
  });

  const markersOf = (farmers: FarmerRow[]) => {
    const markers = new Map<string, string>();
    for (const farmer of farmers) {
      const name = `${farmer.firstName ?? ''} ${farmer.lastName ?? ''}`.trim();
      markers.set(farmer.id, `farmer id of ${name}`);
      if (digits(farmer.phone).length >= 9) markers.set(digits(farmer.phone).slice(-9), `phone of ${name}`);
    }
    return markers;
  };

  /** Farmers' full names, as leak markers for callers outside their region. */
  const namesOf = (farmers: FarmerRow[]) => new Map(farmers
    .map(farmer => `${farmer.firstName ?? ''} ${farmer.lastName ?? ''}`.trim())
    .filter(name => name.includes(' '))
    .map(name => [name, `name of ${name}`] as [string, string]));

  for (const [role, email] of [
    ['Mzuzu officer', SEEDED.officerMzuzu],
    ['Mzuzu manager', SEEDED.managerMzuzu.email],
    ['Mzuzu farmer', JOURNEY.otherRegionFarmer.email],
  ] as const) {
    test(`${role} sees nothing from Nakuru`, async ({ request }) => {
      const markers = new Map([...markersOf(nakuru), ...namesOf(nakuru), ...nakuruStaff]);
      const leaks = await leaksFor(request, await apiToken(request, email), markers, nakuru[0].id);
      expect(leaks, leaks.join('\n')).toEqual([]);
    });
  }

  test('a farmer sees no other farmer', async ({ request }) => {
    const token = await apiToken(request, JOURNEY.farmer.email);
    const others = nakuru.filter(farmer => farmer.id !== JOURNEY.farmer.id);
    const leaks = await leaksFor(request, token, markersOf(others), others[0].id);
    expect(leaks, leaks.join('\n')).toEqual([]);
  });
});
