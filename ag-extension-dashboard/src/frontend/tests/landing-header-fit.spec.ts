import { test, expect, type Page } from '@playwright/test';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The landing page's top bar on a phone, in every language the app ships: the sign-up button keeps
 * its label on one line inside the button (a 360px phone showed "Get / started" spilling out of it),
 * nothing in the bar runs off either edge of the screen, and the language list opens on screen
 * (it opened half off the left edge, cutting language names).
 *
 * 320px is the narrowest phone we support and 360px the most common Android width; 375, 390 and
 * 412px were checked by hand in every language when this was fixed.
 */
const LANGUAGES = readdirSync(fileURLToPath(new URL('../public/locales', import.meta.url)))
  .filter(name => name.endsWith('.json'))
  .map(name => name.replace(/\.json$/, ''));

const PHONE_WIDTHS = [320, 360];

/** One init script for the whole test: the language comes from the address, `/?lang=xx`. */
async function openLandingIn(page: Page, language: string) {
  await page.goto(`/?lang=${language}`, { waitUntil: 'domcontentloaded' });
  // The page renders only once its language has loaded; measure with the page's own fonts.
  await expect(page.locator('nav').first()).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
}

async function prepare(page: Page, width: number) {
  await page.setViewportSize({ width, height: 720 });
  await page.route(
    url => url.pathname.startsWith('/api/'),
    route =>
      route.fulfill({ status: 404, contentType: 'application/json', body: '{"success":false}' })
  );
  await page.addInitScript(() => {
    const language = new URL(window.location.href).searchParams.get('lang');
    if (language) window.localStorage.setItem('preferred_language', language);
  });
}

async function measureTopBar(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector('nav')?.firstElementChild;
    const signUp = [...(bar?.querySelectorAll('button') ?? [])].find(button =>
      button.className.includes('bg-emerald-600')
    );
    if (!bar || !signUp) return null;
    const range = document.createRange();
    range.selectNodeContents(signUp);
    const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
    const width = document.documentElement.clientWidth;
    const rects = [...bar.querySelectorAll('*')].map(element => element.getBoundingClientRect());
    return {
      label: signUp.textContent?.trim() ?? '',
      lines,
      spills:
        signUp.scrollHeight > signUp.clientHeight + 1 ||
        signUp.scrollWidth > signUp.clientWidth + 1,
      offLeftBy: Math.max(0, Math.round(-Math.min(...rects.map(rect => rect.left)))),
      offRightBy: Math.max(0, Math.round(Math.max(...rects.map(rect => rect.right)) - width)),
      scrollsSideways: document.documentElement.scrollWidth > width,
    };
  });
}

test.describe('@release landing top bar on phones', () => {
  test.setTimeout(240_000);

  for (const width of PHONE_WIDTHS) {
    test(`the sign-up button fits on one line at ${width}px in every language`, async ({
      page,
    }) => {
      await prepare(page, width);
      const problems: string[] = [];
      for (const language of LANGUAGES) {
        await openLandingIn(page, language);
        const bar = await measureTopBar(page);
        if (!bar) {
          problems.push(`${language}: no sign-up button in the top bar`);
          continue;
        }
        const faults = [
          bar.lines > 1 && `${bar.lines} lines`,
          bar.spills && 'spills out of the button',
          bar.offLeftBy && `${bar.offLeftBy}px off the left edge`,
          bar.offRightBy && `${bar.offRightBy}px off the right edge`,
          bar.scrollsSideways && 'the page scrolls sideways',
        ].filter(Boolean);
        if (faults.length) problems.push(`${language} "${bar.label}": ${faults.join(', ')}`);
      }
      expect(problems).toEqual([]);
    });

    for (const language of ['en', 'ar']) {
      test(`the language list opens on screen at ${width}px (${language})`, async ({ page }) => {
        await prepare(page, width);
        await openLandingIn(page, language);
        await page.locator('nav button[aria-haspopup="listbox"]').first().click();
        // The list's panel: the positioned box around its search field.
        const panel = page
          .locator('nav')
          .getByRole('textbox')
          .locator('xpath=ancestor::div[contains(@class, "absolute")][1]');
        await expect(panel).toBeVisible();
        const box = await panel.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      });
    }
  }
});
