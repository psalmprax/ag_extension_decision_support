import { expect, test, type Page } from '@playwright/test';
import { SEEDED_PASSWORD } from './helpers/auth';
import { JOURNEY, signedIn } from './helpers/journey';

/**
 * A farmer opens the video-call link their officer sent. The join page was listed only among the
 * signed-out pages, though it needs a signed-in person: a farmer signed in on their phone was told
 * "There is no page at /tele-call/…" and shown their officer chat, and one who signed in first was
 * sent to the same place. Rooms are opened over the call's socket, so any well-formed room id
 * reaches the join page, which waits there for the officer.
 */
const roomId = () => `tele-${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;

async function expectOnTheCall(page: Page, room: string): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`/tele-call/${room}$`));
  await expect(page.getByRole('heading', { name: 'Video call' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(`Joining as ${JOURNEY.farmer.name}`)).toBeVisible();
  await expect(page.getByText(/There is no page at/)).toHaveCount(0);
}

test.describe("a farmer opens their officer's video-call link", () => {
  test('signed in on a phone, the link opens the call', async ({ browser }) => {
    const { context, page } = await signedIn(browser, JOURNEY.farmer.email);
    await page.setViewportSize({ width: 390, height: 844 });
    const room = roomId();
    await page.goto(`/tele-call/${room}`);
    await expectOnTheCall(page, room);
    await context.close();
  });

  test('signed out, the link asks them to sign in and then opens the call', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const room = roomId();
    await page.goto(`/tele-call/${room}`);
    await expect(page).toHaveURL(/\/login$/);
    await page.locator('#login-email').fill(JOURNEY.farmer.email);
    await page.locator('#login-password').fill(SEEDED_PASSWORD);
    await page.locator('form button[type="submit"]').click();
    await expectOnTheCall(page, room);
    await context.close();
  });
});
