import { expect, test, type BrowserContext, type Page } from '@playwright/test';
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

/** The link asks the farmer to sign in, then brings them back to the call. */
async function signInFromTheLink(page: Page, room: string): Promise<void> {
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await page.locator('#login-email').fill(JOURNEY.farmer.email);
  await page.locator('#login-password').fill(SEEDED_PASSWORD);
  await page.locator('form button[type="submit"]').click();
  await expectOnTheCall(page, room);
}

/** A farmer who signed in more than a week ago: the app remembers them, the session is gone. */
async function lapsedFarmer(context: BrowserContext, page: Page, stale: boolean): Promise<void> {
  await context.clearCookies();
  if (stale) {
    const url = new URL(page.url()).origin;
    await context.addCookies([
      { name: 'ag_token', value: 'expired', url },
      { name: 'ag_csrf', value: 'expired', url },
    ]);
  }
}

test.describe("a farmer opens their officer's video-call link", () => {
  test('signed in on a phone, the link opens the call, and the page leads back to the officer chat', async ({ browser }) => {
    const { context, page } = await signedIn(browser, JOURNEY.farmer.email);
    await page.setViewportSize({ width: 390, height: 844 });
    const room = roomId();
    await page.goto(`/tele-call/${room}`);
    await expectOnTheCall(page, room);
    // Shown without the app's menus, the page needs its own way back.
    await page.getByRole('link', { name: 'My officer' }).click();
    await expect(page).toHaveURL(/\/my-officer$/);
    await expect(page.getByText(/There is no page at/)).toHaveCount(0);
    await context.close();
  });

  test('signed out, the link asks them to sign in and then opens the call', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const room = roomId();
    await page.goto(`/tele-call/${room}`);
    await signInFromTheLink(page, room);
    await context.close();
  });

  test('with a lapsed session (no cookies left), the link asks them to sign in and then opens the call', async ({ browser }) => {
    const { context, page } = await signedIn(browser, JOURNEY.farmer.email);
    await lapsedFarmer(context, page, false);
    const room = roomId();
    await page.goto(`/tele-call/${room}`);
    await signInFromTheLink(page, room);
    await context.close();
  });

  test('with a session the server no longer accepts, the link asks them to sign in and then opens the call', async ({ browser }) => {
    const { context, page } = await signedIn(browser, JOURNEY.farmer.email);
    await lapsedFarmer(context, page, true);
    const room = roomId();
    await page.goto(`/tele-call/${room}`);
    await signInFromTheLink(page, room);
    await context.close();
  });
});
