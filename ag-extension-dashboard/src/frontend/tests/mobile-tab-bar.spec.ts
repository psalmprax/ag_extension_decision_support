import { test, expect, type Page } from '@playwright/test';
import { languageFromQuery, mockDemoBackend, signInAs } from './helpers/app';

/**
 * The phone tab bar and the round AI button beside it. Beside the button the bar had 224px at
 * 320px, so its labels pushed "Menu" out of the bar, under the button; in French, Spanish,
 * Portuguese, Arabic and other languages that happened at 360px too. Now every tab stays inside
 * the bar, and when the labels do not fit beside the AI button, the button sits above the bar.
 */
const OFFICER = { id: 'demo-farmer-1', email: 'demo@agridemo.io', firstName: 'Emmanuel', lastName: 'Mwangi', role: 'extension_officer', region: 'Machakos', isDemo: true };
const FARMER = { id: 'farmer-1', email: 'farmer@example.test', firstName: 'Grace', lastName: 'Wanjiku', role: 'farmer', region: 'Nakuru', isDemo: false };
// English, Swahili, and the languages whose labels ran longest.
const LANGUAGES = ['en', 'sw', 'fr', 'pt', 'ar', 'de', 'cs', 'om'];

async function measure(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-testid="mobile-tab-bar"]');
    const ai = document.querySelector('[data-testid="floating-ai-button"]');
    if (!bar) return null;
    const box = bar.getBoundingClientRect();
    const faults: string[] = [];
    const tabs = [...bar.querySelectorAll('button')];
    for (const tab of tabs) {
      const r = tab.getBoundingClientRect();
      const name = tab.getAttribute('aria-label') || tab.textContent?.trim() || '?';
      if (r.left < box.left - 1 || r.right > box.right + 1) faults.push(`"${name}" outside the bar`);
      // Something a person can tap: nothing lies over its centre.
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !tab.contains(hit)) faults.push(`"${name}" is covered`);
    }
    let aiBeside = false;
    if (ai) {
      const a = ai.getBoundingClientRect();
      if (a.left < box.right && box.left < a.right && a.top < box.bottom && box.top < a.bottom) faults.push('the AI button overlaps the bar');
      aiBeside = a.top < box.bottom && a.bottom > box.top;
    }
    const cut = [...bar.querySelectorAll<HTMLElement>('[data-tab-label]')]
      .filter(label => label.scrollWidth > label.clientWidth + 1)
      .map(label => label.textContent?.trim() ?? '');
    return { faults, aiShown: Boolean(ai), aiBeside, cut };
  });
}

for (const [role, user, tab] of [['officer', OFFICER, 'dashboard'], ['farmer', FARMER, 'farmer_dashboard']] as const) {
  test(`@release ${role}: every tab stays in the phone tab bar and can be tapped, in every width and language`, async ({ page }) => {
    test.setTimeout(240_000);
    await mockDemoBackend(page, () => undefined);
    await signInAs(page, user, tab);
    await languageFromQuery(page);
    const problems: string[] = [];
    for (const language of LANGUAGES) {
      await page.setViewportSize({ width: 360, height: 720 });
      // Field visits shows the AI button (a screen with its own message box would not).
      await page.goto(`/visits?lang=${language}`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('mobile-tab-bar')).toBeVisible({ timeout: 90_000 });
      await page.evaluate(() => document.fonts.ready);
      for (const width of [320, 360, 412]) {
        await page.setViewportSize({ width, height: 720 });
        await page.waitForTimeout(250);
        const bar = await measure(page);
        if (!bar) problems.push(`${language} ${width}px: no tab bar`);
        else if (!bar.aiShown) problems.push(`${language} ${width}px: no AI button`);
        else if (bar.faults.length) problems.push(`${language} ${width}px: ${bar.faults.join(', ')}`);
        // The AI button stays beside the bar only while every label fits there.
        else if (bar.aiBeside && bar.cut.length) problems.push(`${language} ${width}px: beside the AI button, cut: ${bar.cut.join(', ')}`);
      }
    }
    expect(problems).toEqual([]);
  });
}

test('@release in English at 360px the AI button stays beside the tab bar, with every label whole', async ({ page }) => {
  await mockDemoBackend(page, () => undefined);
  await signInAs(page, OFFICER);
  await languageFromQuery(page);
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto('/visits?lang=en', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('mobile-tab-bar')).toBeVisible({ timeout: 90_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  const bar = await measure(page);
  expect(bar).toMatchObject({ faults: [], aiShown: true, aiBeside: true, cut: [] });
});
