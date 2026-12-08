import { test, expect, type Page } from '@playwright/test';
import { languageFromQuery } from './helpers/app';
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
  await languageFromQuery(page);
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
    // What a person can see: the bar's unseen measuring copy (navFit.ts) is clipped and invisible.
    const rects = [...bar.querySelectorAll('*')]
      .filter(element => getComputedStyle(element).visibility !== 'hidden')
      .map(element => element.getBoundingClientRect());
    // The visible menu button: squeezing it below 36px made it hard to tap (20px in Ukrainian at 360px).
    const menuButton = [...bar.querySelectorAll('[data-landing-menu-button]')]
      .map(button => button.getBoundingClientRect())
      .find(rect => rect.width > 0);
    // The bar keeps its side margins: buttons and the logo stay inside its padding, as in the app
    // header. (Ukrainian at 360px once ran 1px off the screen on CI's fonts, 13px into the margin.)
    const style = getComputedStyle(bar);
    const box = bar.getBoundingClientRect();
    const inside = { left: box.left + parseFloat(style.paddingLeft), right: box.right - parseFloat(style.paddingRight) };
    const controls = [...bar.querySelectorAll('button, a, img')]
      .map(element => element.getBoundingClientRect())
      .filter(rect => rect.width > 0);
    return {
      label: signUp.textContent?.trim() ?? '',
      menuButtonWidth: menuButton ? Math.round(menuButton.width) : 0,
      intoMarginBy: Math.round(Math.max(
        0,
        inside.left - Math.min(...controls.map(rect => rect.left)),
        Math.max(...controls.map(rect => rect.right)) - inside.right,
      )),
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
          bar.menuButtonWidth < 36 && `the menu button is ${bar.menuButtonWidth}px wide`,
          bar.intoMarginBy && `${bar.intoMarginBy}px into the side margin`,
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

  test('the name beside the logo shows where it fits, and is never cut', async ({ page }) => {
    // It gives way when the bar is short of room (Ukrainian at 360px) rather than push the
    // buttons into the margin; on a common 390px phone in English it is there.
    await prepare(page, 390);
    await openLandingIn(page, 'en');
    const name = () =>
      page.evaluate(() => {
        const box = document.querySelector('[data-testid="landing-logo-and-name"]');
        const text = box?.lastElementChild;
        if (!box || !text) return 'missing';
        const outer = box.getBoundingClientRect();
        const inner = text.getBoundingClientRect();
        // Below the logo's line it is out of sight only because the box clips it.
        if (inner.top >= outer.bottom) return getComputedStyle(box).overflowY === 'hidden' ? 'hidden' : 'on a second line';
        // Shown means all of it, on the logo's line, inside its box.
        return inner.bottom <= outer.bottom + 0.5 && inner.right <= outer.right + 0.5 ? 'shown' : 'cut';
      });
    expect(await name()).toBe('shown');
    for (const width of [320, 340, 360, 375]) {
      await page.setViewportSize({ width, height: 720 });
      await page.waitForTimeout(100);
      expect(['shown', 'hidden']).toContain(await name());
    }
  });
});

/**
 * The same bar on tablets and desktops, in every language: no link, button or the language switch
 * wraps onto a second line or runs into its neighbour, and the page never scrolls sideways. On
 * gpexts.com at about 1700px the bar showed every link in a 1152px row, so "Sign in" wrapped and
 * "Farm advisor" ran under the language switch; in Swahili and French several items overlapped.
 * The bar now shows only the links that fit (navFit.ts) and the menu lists the rest.
 */
// 1700px is about where the report came from; 1366 and 1600 are common laptop and monitor widths.
const DESKTOP_WIDTHS = [768, 1024, 1280, 1366, 1440, 1536, 1600, 1700, 1920];

async function measureBarItems(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector('nav')?.firstElementChild;
    if (!bar) return null;
    const items = [...bar.querySelectorAll('a, button')]
      .filter(element => !element.closest('[aria-hidden="true"]'))
      .map(element => ({ element, box: element.getBoundingClientRect() }))
      .filter(item => item.box.width > 0);
    const name = (element: Element) =>
      (element.textContent || element.getAttribute('aria-label') || '').trim().slice(0, 30);
    /** Lines of text in an element (icons sit at other heights, so only text counts). */
    const linesOf = (element: Element) => {
      const tops = new Set<number>();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) if (rect.width > 0) tops.add(Math.round(rect.top));
      }
      return tops.size;
    };
    const faults: string[] = [];
    for (const item of items) if (linesOf(item.element) > 1) faults.push(`"${name(item.element)}" wraps`);
    items.forEach((a, index) => {
      for (const b of items.slice(index + 1)) {
        if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
        const overlap =
          a.box.left < b.box.right - 1 && b.box.left < a.box.right - 1 &&
          a.box.top < b.box.bottom - 1 && b.box.top < a.box.bottom - 1;
        if (overlap) faults.push(`"${name(a.element)}" overlaps "${name(b.element)}"`);
      }
    });
    // Every link in the bar sits inside the room set aside for links, so it cannot reach the buttons.
    const room = document.querySelector('[data-testid="landing-bar-links"]')?.getBoundingClientRect();
    for (const item of items) {
      if (item.element.tagName !== 'A' || !room) continue;
      if (item.box.left < room.left - 0.5 || item.box.right > room.right + 0.5) {
        faults.push(`"${name(item.element)}" spills out of the room for links`);
      }
    }
    const width = document.documentElement.clientWidth;
    if (items.some(item => item.box.left < 0 || item.box.right > width)) faults.push('runs off the screen');
    if (document.documentElement.scrollWidth > width) faults.push('the page scrolls sideways');
    const links = items.filter(item => item.element.tagName === 'A').map(item => name(item.element));
    return { faults, links };
  });
}

async function waitForStableBar(page: Page) {
  await page.waitForFunction(async () => {
    const snapshot = () => {
      const slot = document.querySelector('[data-testid="landing-bar-links"]');
      const bar = document.querySelector('nav')?.firstElementChild;
      if (!slot || !bar) return null;
      return JSON.stringify({
        room: slot.getBoundingClientRect().width,
        links: [...bar.querySelectorAll('a')]
          .filter(link => !link.closest('[aria-hidden="true"]'))
          .map(link => {
            const { x, y, width, height } = link.getBoundingClientRect();
            return [link.textContent?.trim(), x, y, width, height];
          }),
      });
    };
    // The bar re-measures in its resize observer, which runs after this frame's animation
    // callbacks, and React re-renders after that; so one frame unchanged proves nothing. Ask for
    // the bar to stay the same across three frames and a short pause.
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const before = snapshot();
    await frame();
    await frame();
    await new Promise<void>(resolve => setTimeout(resolve, 50));
    await frame();
    return before !== null && before === snapshot();
  });
}

test.describe('@release landing top bar on tablets and desktops', () => {
  test.setTimeout(480_000);

  test('nothing in the bar wraps or overlaps, at any width, in every language', async ({ page }) => {
    await prepare(page, DESKTOP_WIDTHS[0]);
    const problems: string[] = [];
    for (const language of LANGUAGES) {
      await openLandingIn(page, language);
      for (const width of DESKTOP_WIDTHS) {
        await page.setViewportSize({ width, height: 720 });
        await waitForStableBar(page);
        const bar = await measureBarItems(page);
        if (!bar) problems.push(`${language} ${width}px: no top bar`);
        else if (bar.faults.length) problems.push(`${language} ${width}px: ${bar.faults.join(', ')}`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('with a larger text setting, nothing in the bar wraps or overlaps', async ({ page }) => {
    // Some people set their browser's text size above 16px; the gaps between links widen with it.
    await prepare(page, 1280);
    const problems: string[] = [];
    for (const language of ['en', 'fr', 'sw', 'ar']) {
      await openLandingIn(page, language);
      await page.addStyleTag({ content: 'html { font-size: 20px !important; }' });
      // Every 24px from 1024 to 1920: whether the last link fits depends on the exact width.
      for (let width = 1024; width <= 1920; width += 24) {
        await page.setViewportSize({ width, height: 720 });
        await waitForStableBar(page);
        const bar = await measureBarItems(page);
        if (!bar) problems.push(`${language} ${width}px: no top bar`);
        else if (bar.faults.length) problems.push(`${language} ${width}px: ${bar.faults.join(', ')}`);
      }
    }
    expect(problems).toEqual([]);
  });

  test('in English, the most important links are in the bar from 1280px, and the rest in the menu', async ({ page }) => {
    await prepare(page, 1280);
    await openLandingIn(page, 'en');
    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 720 });
      await waitForStableBar(page);
      const bar = await measureBarItems(page);
      expect(bar?.links).toEqual(expect.arrayContaining(['Services', 'How it works', 'Trust & safety', 'FAQ']));
      await page.getByRole('button', { name: 'Open menu' }).click();
      const inMenu = await page.getByRole('navigation', { name: 'Page sections' }).getByRole('link').allTextContents();
      // The menu lists what the bar does not, and the bar and menu together list every section.
      expect(inMenu.filter(link => bar?.links.includes(link))).toEqual([]);
      expect(inMenu.length + (bar?.links.length ?? 0)).toBe(12);
      await page.keyboard.press('Escape');
    }
  });
});
