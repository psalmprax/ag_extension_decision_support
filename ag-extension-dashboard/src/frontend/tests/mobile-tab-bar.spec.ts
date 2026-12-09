import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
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
    // The page keeps room at its end for whatever sits there (the bar, or the AI button above it),
    // so the last content can be scrolled out from under them.
    const main = document.querySelector('main');
    const highest = Math.min(box.top, ai ? ai.getBoundingClientRect().top : box.top);
    if (main && parseFloat(getComputedStyle(main).paddingBottom) < window.innerHeight - highest - 1) {
      faults.push(`the page keeps ${getComputedStyle(main).paddingBottom} at its end, under ${Math.round(window.innerHeight - highest)}px of bar and button`);
    }
    const cut = [...bar.querySelectorAll<HTMLElement>('[data-tab-label]')]
      .filter(label => label.scrollWidth > label.clientWidth + 1)
      .map(label => label.textContent?.trim() ?? '');
    return { faults, aiShown: Boolean(ai), aiBeside, cut };
  });
}

/**
 * Contrast of each tab label against the bar's glass laid over the page: axe cannot see through a
 * translucent background and reports it as unknown, so this works it out the way WCAG does.
 */
async function faintTabLabels(page: Page) {
  return page.evaluate(() => {
    const unreadable: string[] = [];
    const parse = (value: string) => {
      // Tokens in another colour space (oklch, color-mix) would be read wrongly: say so instead.
      if (!value.startsWith('rgb')) unreadable.push(value);
      const parts = (value.match(/[\d.]+/g) ?? []).map(Number);
      return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts.length > 3 ? parts[3] : 1 };
    };
    const over = (top: { r: number; g: number; b: number; a: number }, under: { r: number; g: number; b: number }) => ({
      r: top.r * top.a + under.r * (1 - top.a),
      g: top.g * top.a + under.g * (1 - top.a),
      b: top.b * top.a + under.b * (1 - top.a),
    });
    const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const channel = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const bar = document.querySelector('[data-testid="mobile-tab-bar"]');
    if (!bar) return ['no tab bar'];
    // The page behind the bar: the first solid background up from the main area.
    let page = { r: 255, g: 255, b: 255 };
    for (let el: Element | null = document.querySelector('main'); el; el = el.parentElement) {
      const bg = parse(getComputedStyle(el).backgroundColor);
      if (bg.a > 0.99) { page = bg; break; }
    }
    const out: string[] = [];
    for (const label of bar.querySelectorAll<HTMLElement>('[data-tab-label]')) {
      const layers: Element[] = [];
      for (let el: Element | null = label; el && el !== bar.parentElement; el = el.parentElement) layers.unshift(el);
      const behind = layers.reduce((under, el) => over(parse(getComputedStyle(el).backgroundColor), under), page);
      const text = over(parse(getComputedStyle(label).color), behind);
      const [light, dark] = [luminance(text), luminance(behind)].sort((x, y) => y - x);
      const ratio = (light + 0.05) / (dark + 0.05);
      if (ratio < 4.5) out.push(`"${label.textContent?.trim()}" at ${ratio.toFixed(2)}:1`);
    }
    if (!bar.querySelector('[aria-current="page"]')) out.push('no tab is shown as the current one, so its pill went unchecked');
    return unreadable.length ? [...out, `colours this check cannot read: ${[...new Set(unreadable)].join(', ')}`] : out;
  });
}

/** The bars' own labels, padlocks and AI button: readable in light and dark, big enough to tap. */
async function barsThemselves(page: Page, barTabPath: string) {
  const problems: string[] = [];
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width: 360, height: 720 });
    // A screen of the bar's own, so the selected tab's pill is checked too.
    await page.goto(`${barTabPath}?lang=en&theme=${theme}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('mobile-tab-bar')).toBeVisible({ timeout: 90_000 });
    const faint = await faintTabLabels(page);
    if (faint.length) problems.push(`tab labels too faint in ${theme} mode: ${faint.join(', ')}`);
  }
  // The bars themselves (labels, padlocks, the AI button) pass contrast and target size, beside
  // and above each other; the every-screen test sets them aside so they cannot hide page content.
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto('/visits?lang=en', { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('mobile-tab-bar')).toBeVisible({ timeout: 90_000 });
    await page.waitForTimeout(250);
    const { violations } = await new AxeBuilder({ page })
      .include('[data-testid="mobile-tab-bar"]')
      .include('[data-testid="floating-ai-button"]')
      .withRules(['color-contrast', 'target-size'])
      .analyze();
    for (const v of violations) problems.push(`bars at ${width}px: ${v.id} on ${v.nodes.map(n => n.target.join(' ')).join(', ')}`);
  }
  return problems;
}

for (const [role, user, tab, barTabPath] of [['officer', OFFICER, 'dashboard', '/portfolio'], ['farmer', FARMER, 'farmer_dashboard', '/dashboard']] as const) {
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
      // The same place for the AI button with one of the bar's tabs selected (its label set heavier).
      await page.setViewportSize({ width: 360, height: 720 });
      await page.waitForTimeout(250);
      const onVisits = (await measure(page))?.aiBeside;
      await page.goto(`${barTabPath}?lang=${language}`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('mobile-tab-bar')).toBeVisible({ timeout: 90_000 });
      await page.waitForTimeout(250);
      const onBarTab = (await measure(page))?.aiBeside;
      if (onVisits !== onBarTab) problems.push(`${language} 360px: the AI button moves when a tab is selected`);
    }
    problems.push(...(await barsThemselves(page, barTabPath)));
    expect(problems).toEqual([]);
  });
}

test('@release the AI button stays put when a tab is selected, even where the labels only just fit', async ({ page }) => {
  // A selected tab's label is set heavier. Measured from the labels as shown, the AI button jumped
  // between beside and above the bar on switching tabs wherever the labels only just fitted; the
  // English labels cross that line between 334 and 346px.
  await mockDemoBackend(page, () => undefined);
  await signInAs(page, OFFICER);
  await languageFromQuery(page);
  const placeAt = async (path: string) => {
    await page.setViewportSize({ width: 360, height: 720 });
    await page.goto(`${path}?lang=en`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('mobile-tab-bar')).toBeVisible({ timeout: 90_000 });
    await page.evaluate(() => document.fonts.ready);
    const places: string[] = [];
    for (let width = 334; width <= 346; width++) {
      await page.setViewportSize({ width, height: 720 });
      await page.waitForTimeout(150);
      places.push(`${width}: ${(await measure(page))?.aiBeside ? 'beside' : 'above'}`);
    }
    return places;
  };
  // Field visits is not one of the bar's tabs; Farmers is, so its label is set heavier there.
  expect(await placeAt('/portfolio')).toEqual(await placeAt('/visits'));
});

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

test('@release with a larger browser text size the labels stay whole, the AI button moving above the bar', async ({ page }) => {
  // The bar's padding, icons and the room kept for the AI button are in rem and grow with the
  // browser's text size; the fit rule assumed a 16px root, so at 20px it kept the button beside
  // the bar and the English labels were cut at 360px.
  await mockDemoBackend(page, () => undefined);
  await signInAs(page, OFFICER);
  await languageFromQuery(page);
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto('/visits?lang=en', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('mobile-tab-bar')).toBeVisible({ timeout: 90_000 });
  await page.evaluate(() => document.fonts.ready);
  // A 20px default font, as a person sets it in the browser, then a resize so the bar measures
  // again. (Set from a start-up script instead, it took in Chrome but not in Firefox.)
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '125%';
  });
  await page.setViewportSize({ width: 361, height: 720 });
  await page.setViewportSize({ width: 360, height: 720 });
  await page.waitForTimeout(250);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe('20px');
  expect(await measure(page)).toMatchObject({ faults: [], aiShown: true, aiBeside: false, cut: [] });
});

test('@release the Farmers selection bar stays clear of the AI button, beside or above the tab bar', async ({ page }) => {
  // The selection bar sat to clear the AI button beside the tab bar; raised above it (here at
  // 320px), the button tucked 14px under the selection bar.
  await mockDemoBackend(page, () => undefined);
  await signInAs(page, OFFICER);
  await languageFromQuery(page);
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto('/portfolio?lang=en', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Select all' }).click({ timeout: 90_000 });
    const dock = page.getByTestId('farmer-selection-dock');
    await expect(dock).toBeVisible();
    await page.waitForTimeout(400);
    const [d, a] = await Promise.all([dock.boundingBox(), page.getByTestId('floating-ai-button').boundingBox()]);
    expect(d && a, 'both on screen').toBeTruthy();
    const overlap = d && a && d.x < a.x + a.width && a.x < d.x + d.width && d.y < a.y + a.height && a.y < d.y + d.height;
    expect(overlap, `at ${width}px the selection bar and the AI button overlap`).toBeFalsy();
  }
});
