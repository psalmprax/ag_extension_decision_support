import { test, expect, type Page } from '@playwright/test';
import { languageFromQuery, loginAsDemo, mockDemoBackend } from './helpers/app';

/**
 * The logo stays put between the landing page and the app. The landing bar once centred its
 * content in a 1152px column, so at 1920px its logo sat 408px from the edge while the app's sat
 * at 68px, after the menu button; phones and the notch differed too. Both headers now share one
 * layout, and this checks the logo's box on each, at every width, left to right and right to left.
 */
const WIDTHS = [320, 390, 640, 700, 768, 1024, 1440, 1920];
const LANGUAGES = ['en', 'ar'];

async function logoBoxes(page: Page, path: string, language: string) {
  await page.goto(`${path}?lang=${language}`, { waitUntil: 'domcontentloaded' });
  // The logo in the top bar (the landing page's nav, the app's header), not one further down.
  const logo = page.locator(':is(nav, header) img[src*="logo-64"]:visible').first();
  await expect(logo).toBeVisible({ timeout: 90_000 });
  const boxes: Record<string, string> = {};
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 720 });
    await page.waitForTimeout(150);
    const box = await logo.boundingBox();
    boxes[`${language} ${width}px`] = box
      ? `x ${box.x.toFixed(1)}, y ${box.y.toFixed(1)}, ${box.width.toFixed(1)} × ${box.height.toFixed(1)}`
      : 'not shown';
  }
  return boxes;
}

test.describe('@release logo position', () => {
  test.setTimeout(300_000);

  test('the landing page puts the logo exactly where the app header does, at every width', async ({ page }) => {
    await mockDemoBackend(page, () => undefined);
    await languageFromQuery(page);

    const landing: Record<string, string> = {};
    for (const language of LANGUAGES) Object.assign(landing, await logoBoxes(page, '/', language));

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => window.localStorage.setItem('preferred_language', 'en'));
    await loginAsDemo(page);
    const app: Record<string, string> = {};
    for (const language of LANGUAGES) Object.assign(app, await logoBoxes(page, '/dashboard', language));

    expect(landing).toEqual(app);
  });
});
