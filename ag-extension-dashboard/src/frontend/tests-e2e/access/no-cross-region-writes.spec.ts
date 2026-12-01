import { test, expect, type APIResponse } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { SEEDED } from '../helpers/auth';
import { JOURNEY, apiAs, daysFromNow } from '../helpers/journey';

/**
 * The write half of the access check (no-cross-region-data.spec.ts reads). Records that belong
 * to Mary Njeri, a Rift Valley (Nakuru) farmer, are created first: a field with a soil test, a
 * visit and a chat thread. Then people who must not touch them (the Northern Region officer,
 * manager and farmer, and Samuel Kipchumba, another Rift Valley farmer on the same Pro plan as
 * Mary) call every create, update and delete route that takes one of those records' ids. Each must
 * be refused (403, or 404 where the server hides that the record exists), and the records must read
 * back unchanged. Finally Mary and her officer make the same changes themselves, so a 404 above
 * means a hidden record, not a route that never works. The route list is generated from the API
 * (npm run routes:inventory), so a new write route on these records is checked from the day it is
 * added.
 */

const RECORD_KINDS = ['farmer', 'field', 'soilTest', 'visit', 'conversation'] as const;
type RecordKind = (typeof RECORD_KINDS)[number];
const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Method = (typeof WRITE_METHODS)[number];

const isWriteMethod = (method: string): method is Method => (WRITE_METHODS as readonly string[]).includes(method);
const isRecordKind = (kind: RecordKind | null): kind is RecordKind => kind !== null;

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
  .flatMap((line): WriteRoute[] => {
    const [method, template] = line.split(' ');
    if (!isWriteMethod(method) || !template.includes('/:')) return [];
    const segments = template.split('/');
    const kinds = segments.flatMap((segment, i) => (segment.startsWith(':') ? [kindOf(segments[i - 1], segment.slice(1))] : []));
    const known = kinds.filter(isRecordKind);
    return known.length === kinds.length ? [{ method, template, kinds: known }] : [];
  });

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

const urlFor = (route: WriteRoute, ids: Record<RecordKind, string>) => {
  let kindIndex = 0;
  return route.template.replace(/:[A-Za-z]+/g, () => ids[route.kinds[kindIndex++]]);
};

const dataOf = async <T>(res: APIResponse): Promise<T> => {
  expect(res.status(), `${res.url()} answers`).toBeLessThan(300);
  return ((await res.json()) as { data: T }).data;
};

/** Only these keys, so values the server sets itself (timestamps, counts) do not count as changes. */
const pick = (record: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter(key => key in record).map(key => [key, record[key]]));

test.describe('no one changes another region’s or another farmer’s records', () => {
  test.describe.configure({ timeout: 600_000 });

  let ids: Record<RecordKind, string> | undefined;
  let before: unknown;

  /** What Mary and her officer can see of her records: everything a write could have changed. */
  async function snapshot(request: Parameters<typeof apiAs>[0], recordIds: Record<RecordKind, string>) {
    const mary = await apiAs(request, JOURNEY.farmer.email);
    const officer = await apiAs(request, SEEDED.officerNakuru);
    const farmer = await dataOf<Record<string, unknown>>(await officer.get(`/api/v1/farmers/${recordIds.farmer}`));
    const field = await dataOf<Record<string, unknown>>(await mary.get(`/api/v1/fields/${recordIds.field}`));
    const soilTests = await dataOf<Array<Record<string, unknown>>>(await mary.get(`/api/v1/fields/${recordIds.field}/soil-tests`));
    const visit = await dataOf<Record<string, unknown>>(await officer.get(`/api/v1/visits/${recordIds.visit}`));
    const threads = await dataOf<Array<Record<string, unknown>>>(await mary.get('/api/v1/chatbot/conversations'));
    const thread = threads.find(row => row.id === recordIds.conversation);
    expect(thread, 'Mary still has her chat thread').toBeDefined();
    return {
      farmer: pick(farmer, ['firstName', 'lastName', 'phone', 'region', 'notes', 'crops', 'farmSize']),
      field: pick(field, ['name', 'areaHectares', 'farmerId']),
      soilTests: soilTests.map(row => pick(row, ['id', 'labName', 'ph', 'testedAt'])),
      visit: pick(visit, ['status', 'notes', 'scheduledAt', 'farmerId']),
      thread: pick(thread ?? {}, ['title', 'status', 'satisfactionScore']),
    };
  }

  test.beforeAll(async ({ request }) => {
    const mary = await apiAs(request, JOURNEY.farmer.email);
    const officer = await apiAs(request, SEEDED.officerNakuru);

    const field = await dataOf<{ id: string }>(await mary.post('/api/v1/fields', { name: `Access check ${Date.now()}`, areaHectares: 0.5 }));
    const soilTest = await dataOf<{ id: string }>(await mary.post(`/api/v1/fields/${field.id}/soil-tests`, { testedAt: '2024-03-12', labName: 'KALRO Nakuru', ph: 5.8 }));
    const visit = await dataOf<{ id: string }>(await officer.post('/api/v1/visits', {
      farmerId: JOURNEY.farmer.id,
      visitType: 'assessment',
      scheduledAt: new Date(`${daysFromNow(5).date}T09:00:00Z`).toISOString(),
    }));
    const thread = await dataOf<{ id: string }>(await mary.post('/api/v1/chatbot/conversations', { kind: 'farmer_thread', language: 'en' }));

    ids = { farmer: JOURNEY.farmer.id, field: field.id, soilTest: soilTest.id, visit: visit.id, conversation: thread.id };
    before = await snapshot(request, ids);
  });

  test('the sweep covers Mary’s farmer record, field, soil test, visit and chat thread', () => {
    const covered = new Set(WRITE_ROUTES.flatMap(route => route.kinds));
    expect([...covered].sort()).toEqual([...RECORD_KINDS].sort());
    expect(WRITE_ROUTES.length).toBeGreaterThanOrEqual(15);
  });

  for (const [who, email] of [
    ['Mzuzu officer', SEEDED.officerMzuzu],
    ['Mzuzu manager', SEEDED.managerMzuzu.email],
    ['Mzuzu farmer', JOURNEY.otherRegionFarmer.email],
    ['Rift Valley farmer Samuel', 'farmer.nakuru.02@real.agriext.test'],
  ] as const) {
    test(`the ${who} cannot change Mary’s records`, async ({ request }) => {
      expect(ids, 'Mary’s records were created').toBeDefined();
      const caller = await apiAs(request, email);
      const notRefused: string[] = [];
      for (const route of WRITE_ROUTES) {
        const send = { POST: caller.post, PUT: caller.put, PATCH: caller.patch, DELETE: caller.delete }[route.method];
        const res = await send(urlFor(route, ids!), bodyFor(route));
        // 403, or 404 to hide the record. A 2xx changed something; a 400, a plan wall or a server
        // error means the request never reached the access check, so it proves nothing.
        if (res.status() !== 403 && res.status() !== 404) notRefused.push(`${route.method} ${route.template} → ${res.status()}`);
      }
      expect(notRefused, `the ${who} was not refused:\n${notRefused.join('\n')}`).toEqual([]);
    });
  }

  test('Mary’s records read back unchanged', async ({ request }) => {
    expect(await snapshot(request, ids!)).toEqual(before);
  });

  test('Mary and her officer can make those changes themselves', async ({ request }) => {
    // So the refusals above hid records the owners can reach, rather than routes that never work.
    const mary = await apiAs(request, JOURNEY.farmer.email);
    const officer = await apiAs(request, SEEDED.officerNakuru);
    const owned: Array<[typeof mary, Method, string]> = [
      [mary, 'PUT', '/api/v1/fields/:id'],
      [mary, 'POST', '/api/v1/fields/:fieldId/soil-tests'],
      [mary, 'PUT', '/api/v1/chatbot/conversations/:id'],
      [mary, 'POST', '/api/v1/chatbot/conversations/:id/rate'],
      [officer, 'PATCH', '/api/v1/visits/:id'],
    ];
    const failed: string[] = [];
    for (const [owner, method, template] of owned) {
      const route = WRITE_ROUTES.find(candidate => candidate.method === method && candidate.template === template);
      expect(route, `${method} ${template} is in the sweep`).toBeDefined();
      const send = { POST: owner.post, PUT: owner.put, PATCH: owner.patch, DELETE: owner.delete }[method];
      const res = await send(urlFor(route!, ids!), bodyFor(route!));
      if (res.status() >= 300) failed.push(`${method} ${template} → ${res.status()}`);
    }
    expect(failed, `the owner was refused:\n${failed.join('\n')}`).toEqual([]);
  });
});
