import { test, expect, type APIResponse } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { SEEDED } from '../helpers/auth';
import { JOURNEY, apiAs, daysFromNow } from '../helpers/journey';

/**
 * The write half of the access check (no-cross-region-data.spec.ts reads). Records that belong
 * to Mary Njeri, a Rift Valley (Nakuru) farmer, are created first: a field with a soil test, a
 * visit and a chat thread. Then people who must not touch them (the Northern Region officer,
 * manager and farmer, and another Nakuru farmer) call every create, update and delete route
 * that takes one of those records' ids. None may succeed, and the records must read back
 * unchanged afterwards. The route list is generated from the API (npm run routes:inventory), so
 * a new write route on these records is checked from the day it is added.
 */

type RecordKind = 'farmer' | 'field' | 'soilTest' | 'visit' | 'conversation';
type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Which record a path parameter names: by the segment before it, or by its own name. */
function kindOf(previousSegment: string, param: string): RecordKind | null {
  if (previousSegment === 'farmers' || param === 'farmerId') return 'farmer';
  if (previousSegment === 'soil-tests' || param === 'testId') return 'soilTest';
  if (previousSegment === 'fields' || param === 'fieldId') return 'field';
  if (previousSegment === 'visits') return 'visit';
  if (previousSegment === 'conversations') return 'conversation';
  return null;
}

interface WriteRoute { method: Method; template: string; kinds: RecordKind[] }

/** Write routes whose every id is one of Mary's records; routes about other things are left to their own tests. */
const WRITE_ROUTES: WriteRoute[] = (JSON.parse(readFileSync(new URL('./all-routes.json', import.meta.url), 'utf8')) as string[])
  .map(line => line.split(' ') as [string, string])
  .filter(([method, path]) => method !== 'GET' && path.includes('/:'))
  .map(([method, template]) => {
    const segments = template.split('/');
    const kinds = segments.flatMap((segment, i) => (segment.startsWith(':') ? [kindOf(segments[i - 1], segment.slice(1))] : []));
    return { method: method as Method, template, kinds: kinds as RecordKind[] };
  })
  .filter(route => route.kinds.every(kind => kind !== null));

/**
 * A body the owner's own request would pass validation with, so a route that validates before
 * it checks access still reaches the access check.
 */
function bodyFor(route: WriteRoute): unknown {
  const today = daysFromNow(0).date;
  const path = route.template;
  if (path.endsWith('/progress')) return { kind: 'observation', title: 'Should not be recorded', occurredOn: today };
  if (path.endsWith('/soil-tests')) return { testedAt: '2024-03-12', labName: 'Should not be recorded', ph: 6.1 };
  if (path.endsWith('/cycles')) return { cropName: 'maize', plantedOn: today };
  if (path.endsWith('/consents')) return { purpose: 'access_check', version: '1', metadata: {} };
  if (path.endsWith('/rate')) return { rating: 1 };
  if (route.method === 'PUT' && path.includes('/fields/')) return { name: 'Should not change', areaHectares: 9.9 };
  if (route.method === 'PUT' && path.includes('/conversations/')) return { title: 'Should not change' };
  if (route.method === 'PATCH' && path.includes('/farmers/')) return { notes: 'Should not change' };
  if (route.method === 'PATCH' && path.includes('/visits/')) return { status: 'cancelled', notes: 'Should not change' };
  return route.method === 'DELETE' ? undefined : {};
}

const dataOf = async <T>(res: APIResponse): Promise<T> => ((await res.json()) as { data: T }).data;

test.describe('no one changes another region’s or another farmer’s records', () => {
  test.describe.configure({ timeout: 600_000 });

  const ids = {} as Record<RecordKind, string>;
  const fieldName = `Access check ${Date.now()}`;

  test.beforeAll(async ({ request }) => {
    const mary = await apiAs(request, JOURNEY.farmer.email);
    const officer = await apiAs(request, SEEDED.officerNakuru);
    ids.farmer = JOURNEY.farmer.id;

    const field = await mary.post('/api/v1/fields', { name: fieldName, areaHectares: 0.5 });
    expect(field.status(), 'Mary can add a field').toBe(201);
    ids.field = (await dataOf<{ id: string }>(field)).id;

    const soilTest = await mary.post(`/api/v1/fields/${ids.field}/soil-tests`, { testedAt: '2024-03-12', labName: 'KALRO Nakuru', ph: 5.8 });
    expect(soilTest.status(), 'Mary can record a soil test').toBe(201);
    ids.soilTest = (await dataOf<{ id: string }>(soilTest)).id;

    const visit = await officer.post('/api/v1/visits', {
      farmerId: ids.farmer,
      visitType: 'assessment',
      scheduledAt: new Date(`${daysFromNow(5).date}T09:00:00Z`).toISOString(),
    });
    expect(visit.status(), 'the Nakuru officer can plan a visit to Mary').toBe(201);
    ids.visit = (await dataOf<{ id: string }>(visit)).id;

    const thread = await mary.post('/api/v1/chatbot/conversations', { kind: 'farmer_thread', language: 'en' });
    expect(thread.status(), 'Mary can open a chat thread').toBeLessThan(300);
    ids.conversation = (await dataOf<{ id: string }>(thread)).id;
  });

  test('the sweep covers Mary’s farmer record, field, soil test, visit and chat thread', () => {
    const covered = new Set(WRITE_ROUTES.flatMap(route => route.kinds));
    expect([...covered].sort()).toEqual(['conversation', 'farmer', 'field', 'soilTest', 'visit']);
    expect(WRITE_ROUTES.length).toBeGreaterThanOrEqual(15);
  });

  for (const [who, email] of [
    ['Mzuzu officer', SEEDED.officerMzuzu],
    ['Mzuzu manager', SEEDED.managerMzuzu.email],
    ['Mzuzu farmer', JOURNEY.otherRegionFarmer.email],
    ['other Nakuru farmer', JOURNEY.freeFarmer.email],
  ] as const) {
    test(`the ${who} cannot change Mary’s records`, async ({ request }) => {
      const caller = await apiAs(request, email);
      const answered: string[] = [];
      const statuses: string[] = [];
      for (const route of WRITE_ROUTES) {
        let kindIndex = 0;
        const url = route.template.replace(/:[A-Za-z]+/g, () => ids[route.kinds[kindIndex++]]);
        const body = bodyFor(route);
        const send = { POST: caller.post, PUT: caller.put, PATCH: caller.patch, DELETE: caller.delete }[route.method];
        const res = await send(url, body);
        statuses.push(`${res.status()} ${route.method} ${route.template}`);
        if (res.status() < 300) answered.push(`${route.method} ${route.template} → ${res.status()}`);
      }
      // In the CI log, so a 400 (the body never reached the access check) is visible.
      console.log(`${who}:\n  ${statuses.join('\n  ')}`);
      expect(answered, `the ${who} changed Mary's records:\n${answered.join('\n')}`).toEqual([]);
    });
  }

  test('Mary’s records read back unchanged', async ({ request }) => {
    const mary = await apiAs(request, JOURNEY.farmer.email);
    const officer = await apiAs(request, SEEDED.officerNakuru);

    const field = await mary.get(`/api/v1/fields/${ids.field}`);
    expect(field.status()).toBe(200);
    const fieldData = await dataOf<{ name: string; areaHectares?: number | string }>(field);
    expect(fieldData.name).toBe(fieldName);
    expect(Number(fieldData.areaHectares)).toBe(0.5);

    const soilTests = await dataOf<Array<{ id: string; labName?: string }>>(await mary.get(`/api/v1/fields/${ids.field}/soil-tests`));
    expect(soilTests.map(row => row.id)).toEqual([ids.soilTest]);

    const visit = await officer.get(`/api/v1/visits/${ids.visit}`);
    expect(visit.status()).toBe(200);
    expect((await dataOf<{ status: string }>(visit)).status).not.toBe('cancelled');

    expect((await mary.get(`/api/v1/chatbot/conversations/${ids.conversation}/messages`)).status()).toBe(200);
    expect((await officer.get(`/api/v1/farmers/${ids.farmer}`)).status()).toBe(200);
  });
});
