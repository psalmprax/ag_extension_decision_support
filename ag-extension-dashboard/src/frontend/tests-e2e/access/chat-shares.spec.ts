import { test, expect, type APIResponse } from '@playwright/test';
import { SEEDED, loginThroughUi } from '../helpers/auth';
import { JOURNEY, MY_OFFICER_MENU, apiAs, daysFromNow, openMenu, pngPhoto } from '../helpers/journey';

/**
 * Sharing into a farmer–officer chat. Mary Njeri's officer checks a leaf photo and shares the
 * result into her chat, and Mary sees its card with the farmer's steps. Nobody else can share
 * that check: not Samuel, another Rift Valley farmer, into his own chat, and not the Northern
 * Region officer into Mary's. The card is built by the server from the saved check, so what
 * Mary sees is what was checked. A visit, an alert or field conditions go only into the chat
 * of the farmer they are about, and Mary can share where she is.
 */

const SAMUEL = 'farmer.nakuru.02@real.agriext.test';
const SAMUEL_ID = 'e4000000-0000-4000-8000-000000000002';
const SHARE_PATH = '/api/v1/chatbot/messages';

const dataOf = async <T>(res: APIResponse): Promise<T> => {
  expect(res.status(), `${res.url()} answers`).toBeLessThan(300);
  return ((await res.json()) as { data: T }).data;
};

test('an officer shares a photo check into a farmer’s chat, and no one else can share it', async ({ page }) => {
  test.setTimeout(180_000);
  const officer = await apiAs(page.request, SEEDED.officerNakuru);
  const mary = await apiAs(page.request, JOURNEY.farmer.email);

  // The check is saved whether or not the online model answers (an honest "unavailable" is saved too).
  const photo = pngPhoto('leaf.png');
  const check = await dataOf<{ reportId?: string }>(await officer.post('/api/v1/ai/diseases/diagnose/image', {
    imageData: `data:${photo.mimeType};base64,${photo.buffer.toString('base64')}`,
    cropType: 'maize',
  }));
  expect(check.reportId, 'the photo check was saved').toBeTruthy();
  const share = { kind: 'diagnosis', id: check.reportId };

  const marysThread = await dataOf<{ id: string }>(await mary.post('/api/v1/chatbot/conversations', { kind: 'farmer_thread', language: 'en' }));

  const samuel = await apiAs(page.request, SAMUEL);
  const samuelsThread = await dataOf<{ id: string }>(await samuel.post('/api/v1/chatbot/conversations', { kind: 'farmer_thread', language: 'en' }));
  const notHis = await samuel.post(SHARE_PATH, { conversationId: samuelsThread.id, content: 'Look at this', share });
  expect(notHis.status(), 'Samuel cannot share the officer’s check').toBe(404);

  const outsider = await apiAs(page.request, SEEDED.officerMzuzu);
  const notTheirs = await outsider.post(SHARE_PATH, { conversationId: marysThread.id, content: 'Look at this', share });
  expect([403, 404], 'the Northern Region officer cannot share into Mary’s chat').toContain(notTheirs.status());

  const sent = await dataOf<{ metadata: { share?: { kind: string; stepKeys: string[] } } }>(
    await officer.post(SHARE_PATH, { conversationId: marysThread.id, content: 'Here is what the photo check found on your maize.', share }),
  );
  expect(sent.metadata.share?.kind).toBe('diagnosis');
  expect(sent.metadata.share?.stepKeys.length).toBeGreaterThan(0);

  await loginThroughUi(page, JOURNEY.farmer.email);
  // The menu shows the officer's new message as unread.
  await openMenu(page, MY_OFFICER_MENU);
  await expect(page.getByText('Here is what the photo check found on your maize.').last()).toBeVisible({ timeout: 30_000 });
  const card = page.locator('[data-shared="diagnosis"]').last();
  await expect(card).toBeVisible();
  await expect(card).toContainText('From a photo only, not confirmed by an expert.');
  // Mary reads the farmer's version of the steps: the officer's record-keeping step is not there.
  await expect(card).not.toContainText('Record the crop, growth stage');
});

test('a visit is shared only into the chat of the farmer it is with, and a farmer can share where they are', async ({ page }) => {
  test.setTimeout(120_000);
  const officer = await apiAs(page.request, SEEDED.officerNakuru);
  const mary = await apiAs(page.request, JOURNEY.farmer.email);
  const marysThread = await dataOf<{ id: string }>(await mary.post('/api/v1/chatbot/conversations', { kind: 'farmer_thread', language: 'en' }));

  // Booked as cancelled, so no farmer is told and no other test's visit lists change.
  const book = async (farmerId: string) => dataOf<{ id: string }>(await officer.post('/api/v1/visits', {
    farmerId, visitType: 'follow_up', status: 'cancelled', scheduledAt: new Date(`${daysFromNow(5).date}T09:00:00Z`).toISOString(),
  }));
  const marysVisit = await book(JOURNEY.farmer.id);
  const samuelsVisit = await book(SAMUEL_ID);

  const wrongFarmer = await officer.post(SHARE_PATH, { conversationId: marysThread.id, content: 'Our visit', share: { kind: 'visit', id: samuelsVisit.id } });
  expect(wrongFarmer.status(), 'Samuel’s visit cannot go into Mary’s chat').toBe(404);

  const visitCard = await dataOf<{ metadata: { share?: { kind: string; visitType: string } } }>(
    await officer.post(SHARE_PATH, { conversationId: marysThread.id, content: '', share: { kind: 'visit', id: marysVisit.id } }),
  );
  expect(visitCard.metadata.share).toMatchObject({ kind: 'visit', visitType: 'follow_up' });

  // Field conditions are always Mary's own, whatever the request names.
  const conditions = await dataOf<{ metadata: { share?: { kind: string; place: string | null } } }>(
    await officer.post(SHARE_PATH, { conversationId: marysThread.id, content: 'Here are the conditions on your farm now.', share: { kind: 'conditions', farmerId: SAMUEL_ID } }),
  );
  expect(conditions.metadata.share?.kind).toBe('conditions');

  const place = await dataOf<{ content: string; metadata: { share?: { kind: string; lat: number; accuracyM: number | null } } }>(
    await mary.post(SHARE_PATH, { conversationId: marysThread.id, content: '', share: { kind: 'location', lat: -0.3031234, lng: 36.0809876, accuracy: 12 } }),
  );
  expect(place.content).toBe('Shared a place');
  expect(place.metadata.share).toMatchObject({ kind: 'location', lat: -0.30312, accuracyM: 12 });
  const offTheMap = await mary.post(SHARE_PATH, { conversationId: marysThread.id, content: 'Here', share: { kind: 'location', lat: 120, lng: 36 } });
  expect(offTheMap.status()).toBe(400);
});
