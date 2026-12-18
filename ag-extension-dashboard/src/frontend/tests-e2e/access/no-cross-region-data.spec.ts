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

// The farm position arrives as a string: the column is a Decimal, which JSON carries as text.
interface FarmerRow { id: string; phone?: string | null; firstName?: string; lastName?: string; locationLat?: number | string | null; locationLng?: number | string | null }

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

/** About 2.2 km north, in degrees of latitude: well outside the 200 m a report may be filed from. */
const AWAY_FROM_FARM = 0.02;

/**
 * The Nakuru officer completes a visit to a farm but files the report 2.2 km away, so the officer
 * leaderboard, the per-officer figures and the fraud alerts' visit evidence (a geofence breach)
 * all have a Nakuru officer and farmer that a Mzuzu account could be shown. The Nakuru manager
 * must see the evidence, or the Mzuzu checks would prove nothing.
 */
async function completeNakuruVisit(request: APIRequestContext, farmer: FarmerRow, farm: { lat: number; lng: number }): Promise<void> {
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
    location: { latitude: farm.lat + AWAY_FROM_FARM, longitude: farm.lng, accuracy: 15 },
  });
  expect(done.status(), await done.text()).toBeLessThan(300);

  const manager = await apiAs(request, SEEDED.managerNakuru.email);
  const alerts = await manager.get('/api/v1/verification/fraud-alerts');
  expect(alerts.status()).toBe(200);
  const name = `${farmer.firstName} ${farmer.lastName}`;
  const flagged = ((await alerts.json()) as { data: Array<{ farmerName: string; officerName: string }> }).data;
  expect(flagged.some(alert => alert.farmerName === name && alert.officerName === SEEDED.officerNakuruName),
    'the Nakuru manager sees the report filed away from the farm').toBe(true);
  const board = await manager.get('/api/v1/field-intel/leaderboard');
  expect(board.status()).toBe(200);
  expect(((await board.json()) as { data: Array<{ officerName: string }> }).data.map(row => row.officerName),
    'the Nakuru manager sees the Nakuru officer on the leaderboard').toContain(SEEDED.officerNakuruName);
}

/** The title of the alert this test raises, also used to find one an interrupted run left. */
const ACCESS_ALERT = 'Access check:';

/** Resolves, as the Nakuru officer, any alert of this test still in force (a run that was cut short). */
async function resolveAccessAlerts(request: APIRequestContext): Promise<void> {
  const officer = await apiAs(request, SEEDED.officerNakuru);
  const listed = await officer.get('/api/v1/alerts');
  expect(listed.status()).toBe(200);
  for (const alert of ((await listed.json()) as { data: Array<{ id: string; title: string }> }).data) {
    if (!alert.title.startsWith(ACCESS_ALERT)) continue;
    const resolved = await officer.patch(`/api/v1/alerts/${alert.id}/resolve`, {});
    expect(resolved.status(), await resolved.text()).toBe(200);
  }
}

/**
 * The Nakuru officer raises an alert about one of their farmers, naming them in its text, so on
 * any day there is an alert a Mzuzu account could be shown, in the alerts list or any other list
 * that shows alerts (the hourly weather alerts name every farm in an area, but only when the
 * forecast is severe). No farmer is texted, and its place is no region or map place, so the
 * alert worker tells only the farmer's own officer: the user stories run this on live sites.
 * Returns its id as soon as it exists, so that it is resolved even if a later check fails.
 */
async function raiseNakuruAlert(request: APIRequestContext, farmer: FarmerRow): Promise<string> {
  const name = `${farmer.firstName ?? ''} ${farmer.lastName ?? ''}`.trim();
  const raised = await (await apiAs(request, SEEDED.officerNakuru)).post('/api/v1/alerts', {
    type: 'pest', severity: 'medium', title: `${ACCESS_ALERT} fall armyworm scouted at ${name}'s farm`,
    description: `${name}'s maize: an alert no Mzuzu account may see.`, location: 'E2E access check', affectedFarmers: [farmer.id],
  });
  expect(raised.status(), await raised.text()).toBe(201);
  return ((await raised.json()) as { data: { id: string } }).data.id;
}

/** The Nakuru manager must see the alert, with its farmer, or the Mzuzu checks would prove nothing. */
async function expectNakuruManagerSees(request: APIRequestContext, alertId: string, farmer: FarmerRow): Promise<void> {
  const manager = await apiAs(request, SEEDED.managerNakuru.email);
  const seen = ((await (await manager.get('/api/v1/alerts')).json()) as { data: Array<{ id: string; affected_farmers: string[] }> }).data;
  expect(seen.find(alert => alert.id === alertId)?.affected_farmers, 'the Nakuru manager sees the alert and its farmer').toEqual([farmer.id]);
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
  let nakuruAlert = '';

  test.beforeAll(async ({ request }) => {
    nakuru = await farmersOf(request, await apiToken(request, SEEDED.officerNakuru));
    expect(nakuru.length, 'the Nakuru officer has farmers to compare against').toBeGreaterThan(0);
    // A farmer no other story uses, so the extra visit changes nothing they count.
    const visited = nakuru.find(farmer => `${farmer.firstName} ${farmer.lastName}` === SEEDED.nakuruFarmers[5]);
    const farm = { lat: Number(visited?.locationLat), lng: Number(visited?.locationLng) };
    expect(visited && Number.isFinite(farm.lat) && Number.isFinite(farm.lng), `${SEEDED.nakuruFarmers[5]}'s farm has a position`).toBe(true);
    await completeNakuruVisit(request, visited!, farm);
    await resolveAccessAlerts(request);
    nakuruAlert = await raiseNakuruAlert(request, visited!);
    await expectNakuruManagerSees(request, nakuruAlert, visited!);
    nakuruStaff = await nakuruStaffMarkers(request);
  });

  // The alert served its purpose: resolved, it stays out of the Nakuru accounts' lists and digests.
  test.afterAll(async ({ request }) => {
    if (!nakuruAlert) return;
    const resolved = await (await apiAs(request, SEEDED.officerNakuru)).patch(`/api/v1/alerts/${nakuruAlert}/resolve`, {});
    expect(resolved.status(), await resolved.text()).toBe(200);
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
