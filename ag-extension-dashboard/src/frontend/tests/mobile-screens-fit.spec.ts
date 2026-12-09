import { test, expect, type Page } from '@playwright/test';
import { mockDemoBackend, signInAs, stubEmptyAppData } from './helpers/app';

/**
 * Every screen fits a phone: nothing runs past the screen's edge at 320 and 360px, even where an
 * outer box clips it, the page never scrolls sideways, and no form field is under 16px. Content that scrolls sideways on
 * purpose (a table, a row of chips) is left out. Advisory Studio's header once ran 37px past the
 * edge of a 360px phone and cut the description and the blocks under it.
 */
const SCREENS: Record<string, { user: Record<string, unknown> | null; tab?: string; paths: string[] }> = {
  public: { user: null, paths: ['/', '/login', '/register', '/forgot-password', '/reset-password?token=x', '/verify-email?token=x', '/demo', '/diagnosis'] },
  officer: {
    user: { id: 'demo-farmer-1', email: 'demo@agridemo.io', firstName: 'Emmanuel', lastName: 'Mwangi', role: 'extension_officer', region: 'Machakos', isDemo: true },
    paths: ['/dashboard', '/farmer-chat', '/knowledge', '/portfolio', '/visits', '/reports', '/sms', '/analytics', '/fields', '/disease-diagnosis', '/advisory-studio', '/world-monitor', '/register-farmer'],
  },
  admin: {
    user: { id: 'admin-1', email: 'admin@example.test', firstName: 'Ada', lastName: 'Okafor', role: 'admin', region: 'Nairobi', isDemo: false, isSystemAdmin: true },
    paths: ['/dashboard', '/telemetry', '/agents', '/system-health', '/memory', '/email-workflows', '/data-sources', '/mcp-tools', '/user-management', '/ai-assistant'],
  },
  farmer: {
    user: { id: 'farmer-1', email: 'farmer@example.test', firstName: 'Grace', lastName: 'Wanjiku', role: 'farmer', region: 'Nakuru', isDemo: false },
    tab: 'farmer_dashboard',
    paths: ['/dashboard', '/ai-assistant', '/my-officer', '/knowledge', '/visits', '/fields', '/disease-diagnosis'],
  },
};

async function pastTheEdge(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const scrollsSideways = (element: Element) => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const overflow = getComputedStyle(parent).overflowX;
        if ((overflow === 'auto' || overflow === 'scroll') && parent.scrollWidth > parent.clientWidth + 1) return true;
      }
      return false;
    };
    const out: string[] = [];
    if (document.documentElement.scrollWidth > width + 1) out.push(`the page scrolls sideways (${document.documentElement.scrollWidth}px)`);
    for (const element of document.body.querySelectorAll('*')) {
      if (element.closest('[aria-hidden="true"]') || getComputedStyle(element).visibility === 'hidden') continue;
      // Off-screen landing sections are skipped (content-visibility: auto) and keep the size they
      // had before a resize until they scroll into view; they are laid out afresh then.
      if (element.checkVisibility?.({ contentVisibilityAuto: true }) === false) continue;
      const box = element.getBoundingClientRect();
      if (box.width < 1 || box.height < 1 || (box.right <= width + 1 && box.left >= -1)) continue;
      // Name only the outermost element past the edge.
      const parent = element.parentElement?.getBoundingClientRect();
      if (parent && (parent.right > width + 1 || parent.left < -1)) continue;
      if (scrollsSideways(element)) continue;
      out.push(`${element.tagName.toLowerCase()} "${(element.textContent ?? '').trim().slice(0, 40)}" at ${Math.round(box.left)}..${Math.round(box.right)}`);
    }
    return out.slice(0, 4);
  });
}

/** Form fields under 16px: an iPhone zooms the page into them when they are tapped, and stays zoomed. */
async function smallFields(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('input, select, textarea')]
      .filter(field => !['checkbox', 'radio', 'range', 'file', 'color', 'hidden'].includes((field as HTMLInputElement).type))
      .filter(field => field.getBoundingClientRect().width > 0 && getComputedStyle(field).visibility !== 'hidden')
      .filter(field => parseFloat(getComputedStyle(field).fontSize) < 16)
      .map(field => `${field.tagName.toLowerCase()} "${field.getAttribute('aria-label') || field.getAttribute('placeholder') || field.getAttribute('name') || ''}" at ${getComputedStyle(field).fontSize}`)
      .slice(0, 4)
  );
}

for (const [who, { user, tab, paths }] of Object.entries(SCREENS)) {
  test(`@release ${who}: every screen fits a phone's width, with fields big enough not to zoom`, async ({ page }) => {
    test.setTimeout(300_000);
    await mockDemoBackend(page, () => undefined);
    await stubEmptyAppData(page);
    if (user) await signInAs(page, user, tab);
    await page.addInitScript(() => window.localStorage.setItem('preferred_language', 'en'));
    const problems: string[] = [];
    for (const path of paths) {
      await page.setViewportSize({ width: 360, height: 780 });
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('h1:visible, h2:visible, button:visible').first()).toBeVisible({ timeout: 90_000 });
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await page.evaluate(() => document.fonts.ready);
      // A screen showing its error page would pass without being checked.
      expect(await page.getByText('Something went wrong').count(), `${path} shows its error page`).toBe(0);
      for (const width of [320, 360]) {
        await page.setViewportSize({ width, height: 780 });
        await page.waitForTimeout(250);
        const faults = [...(await pastTheEdge(page)), ...(await smallFields(page))];
        if (faults.length) problems.push(`${path} at ${width}px: ${faults.join('; ')}`);
      }
    }
    expect(problems).toEqual([]);
  });
}
