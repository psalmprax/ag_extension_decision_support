import { expect, test, type Page } from '@playwright/test';
import { SEEDED } from '../helpers/auth';
import { E2E_SYSTEM_ADMIN, JOURNEY, apiAs, pngPhoto, signedIn } from '../helpers/journey';
import { SCANNER_CONTROL, STAND_IN_SCANNER } from '../menus/menuStories';

/**
 * The virus scanner can be down, for example just after a deploy. Uploads are then accepted and
 * flagged: System health shows them waiting, and they are scanned once the scanner answers again.
 * One found infected is removed and no longer served. CI runs a stand-in scanner it can take down.
 */
/** What the stand-in scanner reports as infected (not the full EICAR string, which developers' antivirus would quarantine). */
const EICAR = 'notes with the stand-in test signature EICAR-STANDARD-ANTIVIRUS-TEST-FILE';
const fileUrl = (storageKey: string) => `/api/v1/upload/file/${storageKey}`;

async function scanner(state: 'down' | 'up'): Promise<void> {
  const response = await fetch(`${SCANNER_CONTROL}/${state}`, { method: 'POST' });
  expect(response.ok, `the stand-in scanner went ${state}`).toBe(true);
}

/** The figure on one tile of the upload scan panel. */
async function tile(page: Page, label: string): Promise<number> {
  const text = await page.getByRole('region', { name: 'Virus scan of uploads' }).getByRole('group', { name: label }).innerText();
  return Number(text.replace(label, '').replace(/[^\d]/g, ''));
}

test('uploads accepted while the virus scanner is down wait on System health, and are scanned when it is back', async ({ browser, request }) => {
  test.skip(!STAND_IN_SCANNER, 'needs the stand-in virus scanner the CI run starts');
  const officer = await apiAs(request, SEEDED.officerNakuru);
  const { context, page } = await signedIn(browser, E2E_SYSTEM_ADMIN.email, E2E_SYSTEM_ADMIN.password());
  await page.goto('/system-health');
  const panel = page.getByRole('region', { name: 'Virus scan of uploads' });
  await expect(panel.getByRole('group', { name: 'Waiting for a scan' })).toBeVisible();
  const infectedBefore = await tile(page, 'Found infected');
  const waitingBefore = await tile(page, 'Waiting for a scan');
  const eicarFile = () => ({ name: `notes-${Date.now()}.txt`, mimeType: 'text/plain', buffer: Buffer.from(EICAR) });

  // While the scanner answers, an infected file is refused outright.
  const refused = await officer.upload(JOURNEY.farmer.id, eicarFile());
  expect(refused.status()).toBe(400);
  expect(await refused.text()).toContain('failed the malware scan');

  // While the scanner is down, a photo and a file carrying the EICAR test signature are accepted.
  await scanner('down');
  let photo: { filename: string };
  let infected: { filename: string; originalName: string };
  try {
    const sentPhoto = await officer.upload(JOURNEY.farmer.id, pngPhoto(`while-down-${Date.now()}.png`));
    expect(sentPhoto.status(), await sentPhoto.text()).toBe(201);
    photo = (await sentPhoto.json()).data;
    const sentFile = await officer.upload(JOURNEY.farmer.id, eicarFile());
    expect(sentFile.status(), await sentFile.text()).toBe(201);
    infected = (await sentFile.json()).data;
  } finally {
    await scanner('up');
  }

  // System health shows them waiting, with the time the oldest was accepted.
  await page.reload();
  await expect.poll(() => tile(page, 'Waiting for a scan')).toBe(waitingBefore + 2);
  await expect(panel.getByText(/Oldest waiting since/)).toBeVisible();

  // Once the scanner is back, the administrator scans them now rather than at the next run.
  await panel.getByRole('button', { name: 'Scan waiting uploads now' }).click();
  await expect(panel.getByRole('status').filter({ hasText: /^Scanned: \d+\. Found infected: [1-9]\d*\. Could not scan: 0\.$/ })).toBeVisible();
  await expect.poll(() => tile(page, 'Waiting for a scan')).toBe(waitingBefore);
  await expect.poll(() => tile(page, 'Found infected')).toBe(infectedBefore + 1);
  await expect(panel.getByRole('alert')).toContainText('were found infected after they were accepted');
  // The administrator sees which file it was, who sent it and what was found.
  const toLookAt = panel.getByRole('listitem').filter({ hasText: infected.originalName });
  await expect(toLookAt).toContainText('Found infected (Eicar-Test-Signature) and removed.');

  // The clean photo is still served; the infected file is not.
  expect((await officer.get(fileUrl(photo.filename))).status(), 'the clean photo').toBe(200);
  expect((await officer.get(fileUrl(infected.filename))).status(), 'the infected file').toBe(404);
  await context.close();
});
