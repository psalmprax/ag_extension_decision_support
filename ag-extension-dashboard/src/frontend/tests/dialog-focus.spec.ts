import { test, expect, type Page } from '@playwright/test';

/**
 * Opening the video call from a farmer's page, as an officer does: the page behind the call window is
 * hidden from screen readers (aria-hidden) only after focus has left the button that opened it
 * (Chrome otherwise refuses: "Blocked aria-hidden on an element because its descendant retained
 * focus"), focus moves into the window, Escape closes the window but not the farmer's page, and focus
 * comes back to the button.
 *
 * The Vite dev server has no backend: the demo login is mocked, and every other API call answers 404.
 */
const DEMO_USER = {
  id: 'demo-farmer-1',
  email: 'demo@agridemo.io',
  firstName: 'Emmanuel',
  lastName: 'Mwangi',
  role: 'extension_officer',
  region: 'Machakos',
  isDemo: true,
};

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

async function mockBackend(page: Page) {
  await page.route(
    url => url.pathname.startsWith('/api/'),
    route => route.fulfill(json({ success: false, error: 'Not mocked' }, 404))
  );
  await page.route(
    url => url.pathname === '/api/auth/demo',
    route =>
      route.fulfill(
        json({
          success: true,
          data: { token: 'e2e-demo-token', user: DEMO_USER },
          token: 'e2e-demo-token',
          user: DEMO_USER,
        })
      )
  );
  await page.route(
    url => url.pathname === '/api/auth/me',
    route => route.fulfill(json({ success: true, data: DEMO_USER }))
  );
}

/** Records every time aria-hidden is set on an element that holds the focused element. */
async function watchHiddenFocus(page: Page) {
  await page.addInitScript(() => {
    const record: string[] = [];
    (window as unknown as { hiddenOverFocus: string[] }).hiddenOverFocus = record;
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
      const focused = document.activeElement;
      if (
        name === 'aria-hidden' &&
        String(value) === 'true' &&
        focused &&
        focused !== document.body &&
        this.contains(focused)
      ) {
        record.push(
          `${this.id || this.tagName} hid ${focused.tagName}: ${(focused.textContent ?? '').trim().slice(0, 30)}`
        );
      }
      return setAttribute.call(this, name, value);
    };
  });
}

const hiddenOverFocus = (page: Page) =>
  page.evaluate(() => (window as unknown as { hiddenOverFocus: string[] }).hiddenOverFocus);
const focusIsInDialog = (page: Page) =>
  page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));

/**
 * Re-renders the app shell while the call window is open, as any store update does (a notification
 * arriving, data refreshed when the officer comes back from sending the invite link). The shell then
 * registers its keyboard shortcuts again, after the call window's own Escape handling.
 */
async function rerenderAppWhileDialogOpen(page: Page) {
  await page.evaluate(async () => {
    const w = window as unknown as { keydownAdded: number };
    w.keydownAdded = 0;
    const add = window.addEventListener;
    window.addEventListener = function (this: Window, ...args: Parameters<typeof add>) {
      if (args[0] === 'keydown') w.keydownAdded += 1;
      return add.apply(this, args);
    } as typeof add;
    // The Vite dev server serves the app's own store module at this address. Against a built preview
    // this import fails, and so does the test, rather than passing without the re-render.
    const { useAppStore } = await import(
      /* @vite-ignore */ `${location.origin}/src/store/useAppStore.ts`
    );
    useAppStore.setState({});
  });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { keydownAdded: number }).keydownAdded))
    .toBeGreaterThan(0);
}

async function openFarmer(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Try the demo' }).click({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Farmers' }).first().click({ timeout: 30_000 });
  await page.getByRole('main').getByText('Emmanuel Mwangi').first().click({ timeout: 30_000 });
  const video = page.locator('button', { hasText: /^Video$/ });
  await expect(video).toBeVisible({ timeout: 30_000 });
  return video;
}

test.describe('The video call window and the button that opens it', () => {
  test.setTimeout(180_000);

  test('a click on the button: the page is hidden only once focus has left it, and the close button gives focus back', async ({
    page,
  }) => {
    await mockBackend(page);
    await watchHiddenFocus(page);
    const video = await openFarmer(page);

    await video.click();
    await expect(page.getByRole('heading', { name: 'Video call' })).toBeVisible();
    await expect.poll(() => focusIsInDialog(page)).toBe(true);
    expect(await hiddenOverFocus(page)).toEqual([]);

    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(video).toBeFocused();
  });

  test("from the keyboard: Escape closes the call window, the farmer's page stays, and focus comes back", async ({
    page,
  }) => {
    await mockBackend(page);
    await watchHiddenFocus(page);
    const video = await openFarmer(page);

    await video.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => focusIsInDialog(page)).toBe(true);
    expect(await hiddenOverFocus(page)).toEqual([]);

    await rerenderAppWhileDialogOpen(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(video).toBeVisible();
    await expect(video).toBeFocused();
  });
});
