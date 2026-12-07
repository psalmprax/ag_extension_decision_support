import { expect, test, type Page } from '@playwright/test';
import { SEEDED } from '../helpers/auth';
import { E2E_SYSTEM_ADMIN, apiAs, openMenu, signedIn } from '../helpers/journey';

/**
 * A guide an officer uploads is someone's text: a manager approves it for use, but it answers
 * questions only once the system administrator says it is the organisation's own (or its
 * publisher's rights are recorded). The administrator's call, with its reason, is in the audit log.
 */
const RUN = Date.now();
const TITLE = `Nakuru maize spacing guide ${RUN}`;
const REASON = 'Written by our Nakuru agronomists for the long rains; the draft is on our shared drive.';

async function openLibrary(page: Page) {
  await openMenu(page, 'Knowledge');
  await page.getByRole('button', { name: 'Document library' }).click();
  return page.getByRole('region', { name: 'Local guides' });
}

test('an officer adds a guide, a manager approves it, and the administrator marks it as the organisation’s own text', async ({ browser, request }) => {
  // The officer adds a guide written for the area.
  const officer = await signedIn(browser, SEEDED.officerNakuru.email);
  const officerGuides = await openLibrary(officer.page);
  const add = officerGuides.getByRole('form', { name: 'Add a guide' });
  await add.getByLabel('File (PDF, TXT or MD)').setInputFiles({
    name: `maize-spacing-${RUN}.txt`, mimeType: 'text/plain',
    buffer: Buffer.from('Plant maize at 75 cm between rows and 25 cm between plants, one seed per hole, in Nakuru County.'),
  });
  await add.getByLabel('Title').fill(TITLE);
  await add.getByLabel('Crops, separated by commas').fill('maize');
  await add.getByRole('button', { name: 'Add a guide' }).click();
  await expect(officer.page.getByText('Guide added. A manager will review it before it is used in answers.')).toBeVisible();
  await officer.context.close();

  // The manager approves it, and is told it does not answer questions yet.
  const manager = await signedIn(browser, SEEDED.managerNakuru.email);
  const managerGuides = await openLibrary(manager.page);
  const waiting = managerGuides.getByRole('listitem').filter({ hasText: TITLE });
  await waiting.getByRole('button', { name: 'Approve' }).click();
  await expect(manager.page.getByText('Guide approved. It answers questions once it is marked as your organisation’s own text, or its publisher’s rights are recorded.')).toBeVisible();
  // Whose text it is: not the manager's call.
  await expect(managerGuides.getByRole('heading', { name: 'Whose text it is' })).toHaveCount(0);
  await manager.context.close();

  // The system administrator finds it as another publisher's text and marks it as the organisation's own.
  const admin = await signedIn(browser, E2E_SYSTEM_ADMIN.email, E2E_SYSTEM_ADMIN.password());
  const adminGuides = await openLibrary(admin.page);
  await adminGuides.getByLabel('Find a guide by title').fill(TITLE);
  const guide = adminGuides.getByRole('list', { name: 'Guides in use' }).getByRole('listitem').filter({ hasText: TITLE });
  await expect(guide).toContainText('Another publisher’s text');
  await expect(guide).toContainText('Not allowed in answers: no rights are recorded for its publisher (dynamic-ingestion)');
  await guide.getByRole('button', { name: 'Mark as our own text' }).click();
  const form = guide.getByRole('form', { name: `Whose text: ${TITLE}` });
  await form.getByLabel('How do you know your organisation wrote it?').fill(REASON);
  await form.getByRole('button', { name: 'Mark as our own text' }).click();
  await expect(guide).toContainText('Your organisation’s own text');
  // What the answers do now, by their own check, read again from the server.
  await expect(guide).toContainText('Allowed in answers, as your own text');
  await expect(admin.page.getByText('Marked as your organisation’s own text. It can now answer questions.')).toBeVisible();

  // It stays so after a reload, and the audit log holds who did it and why.
  const api = await apiAs(request, E2E_SYSTEM_ADMIN.email, E2E_SYSTEM_ADMIN.password());
  const listed = (await (await api.get(`/api/v1/knowledge/ownership?q=${encodeURIComponent(TITLE)}`)).json()) as { data: Array<{ id: string; ours: boolean }> };
  expect(listed.data).toHaveLength(1);
  expect(listed.data[0].ours).toBe(true);
  const audit = await api.get(`/api/v1/audit-logs?action=knowledge_article.marked_own_text&resourceId=${listed.data[0].id}`);
  expect(audit.status()).toBe(200);
  const entries = ((await audit.json()) as { data: { items: Array<{ actor_email: string; justification: string | null }> } }).data.items;
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ actor_email: E2E_SYSTEM_ADMIN.email, justification: REASON });

  // A manager cannot change it through the API either.
  const managerApi = await apiAs(request, SEEDED.managerNakuru.email);
  const refused = await managerApi.post(`/api/v1/knowledge/ownership/${listed.data[0].id}`, { ours: false, reason: 'A manager trying to change ownership.' });
  expect(refused.status()).toBe(403);
  await admin.context.close();
});
