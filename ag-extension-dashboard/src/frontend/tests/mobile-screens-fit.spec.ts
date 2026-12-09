import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mockDemoBackend, signInAs, stubEmptyAppData } from './helpers/app';

/**
 * Every screen fits a phone: nothing runs past the screen's edge at 320 and 360px, even where an
 * outer box clips it, the page never scrolls sideways, no form field is under 16px, no button or
 * link in a header or tab bar wraps onto a second line, and text contrast and tap targets pass
 * axe in light and dark mode. Content that scrolls sideways on
 * purpose (a table, a row of chips) is left out. Advisory Studio's header once ran 37px past the
 * edge of a 360px phone and cut the description and the blocks under it.
 */
const OFFICER = { id: 'officer-1', email: 'officer@example.test', firstName: 'Emmanuel', lastName: 'Mwangi', role: 'extension_officer', region: 'Machakos', planName: 'Pro', isFree: false, isDemo: false };

/**
 * Who opens which screens. The officer and farmer hold a paid plan: without one, nine of their
 * screens were the plan card and the screens themselves were never measured. The Free officer and
 * the demo are checked apart, as they are shown; the demo in Swahili, whose long words ran a
 * dashboard badge past a 320px screen.
 */
const SCREENS: Record<string, { user: Record<string, unknown> | null; tab?: string; lang?: string; planCard?: boolean; paths: string[] }> = {
  public: { user: null, paths: ['/', '/login', '/register', '/forgot-password', '/reset-password?token=x', '/verify-email?token=x', '/demo', '/diagnosis'] },
  officer: {
    user: OFFICER,
    paths: ['/dashboard', '/farmer-chat', '/knowledge', '/portfolio', '/visits', '/reports', '/sms', '/analytics', '/fields', '/disease-diagnosis', '/advisory-studio', '/world-monitor', '/register-farmer'],
  },
  'Free officer': { user: { ...OFFICER, planName: 'Free', isFree: true }, planCard: true, paths: ['/visits', '/disease-diagnosis', '/analytics'] },
  'demo, in Swahili,': { user: { ...OFFICER, id: 'demo-farmer-1', planName: undefined, isFree: undefined, isDemo: true }, lang: 'sw', paths: ['/dashboard', '/knowledge', '/portfolio'] },
  admin: {
    user: { id: 'admin-1', email: 'admin@example.test', firstName: 'Ada', lastName: 'Okafor', role: 'admin', region: 'Nairobi', isDemo: false, isSystemAdmin: true },
    paths: ['/dashboard', '/telemetry', '/agents', '/system-health', '/memory', '/email-workflows', '/data-sources', '/mcp-tools', '/user-management', '/ai-assistant'],
  },
  farmer: {
    user: { id: 'farmer-1', email: 'farmer@example.test', firstName: 'Grace', lastName: 'Wanjiku', role: 'farmer', region: 'Nakuru', planName: 'Pro', isFree: false, isDemo: false },
    tab: 'farmer_dashboard',
    paths: ['/dashboard', '/ai-assistant', '/my-officer', '/knowledge', '/visits', '/fields', '/disease-diagnosis'],
  },
};

/**
 * The screen itself has drawn: its own heading inside the app's main area, the loading spinner
 * gone. A button in the app's header used to count, so a screen still loading was measured as
 * the empty loading shell. Background polling may keep the network busy, so waiting for it to
 * settle is best effort.
 */
async function screenReady(page: Page, path: string, signedIn: boolean, planCard = false) {
  const heading = page.locator(signedIn ? 'main h1:visible, main h2:visible' : 'h1:visible, h2:visible').first();
  await expect(heading, `${path} never drew its own heading`).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId('screen-loading'), `${path} is still loading`).toHaveCount(0, { timeout: 30_000 });
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready);
  if (signedIn) await expect(page.getByTestId('plan-gate'), `${path}: the plan card ${planCard ? 'missing' : 'instead of the screen'}`).toHaveCount(planCard ? 1 : 0);
}

async function pastTheEdge(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const mapLayers = ':is(.leaflet-tile-pane, .leaflet-overlay-pane, .leaflet-shadow-pane, .leaflet-marker-pane)';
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
      // Left out: what is hidden, and a map's tiles, shapes and markers, which lie past the map's
      // edges by design. The map box, its buttons and any popup are still checked.
      const hidden = element.closest('[aria-hidden="true"]') || getComputedStyle(element).visibility === 'hidden';
      if (hidden || element.closest(mapLayers)) continue;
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

/**
 * Controls cut off by a box that clips what it holds, inside the screen's edge too: the demo's last
 * animation step ran 4px under the animation's frame at 320px, where pastTheEdge does not look.
 */
async function cutByAClippingBox(page: Page) {
  return page.evaluate(() => {
    /** The edges of a box that clips this control, if one cuts it before any box that scrolls. */
    const cutBy = (control: HTMLElement, box: DOMRect) => {
      for (let frame = control.parentElement; frame; frame = frame.parentElement) {
        const overflow = getComputedStyle(frame).overflowX;
        // A box that scrolls lets a person bring the control into view.
        if (overflow === 'auto' || overflow === 'scroll') return null;
        if (overflow !== 'hidden' && overflow !== 'clip') continue;
        const edges = frame.getBoundingClientRect();
        if (box.right > edges.right + 1 || box.left < edges.left - 1) return edges;
      }
      return null;
    };
    const out: string[] = [];
    for (const control of document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [role="button"]')) {
      const box = control.getBoundingClientRect();
      if (box.width < 2 || box.height < 2 || control.closest('[aria-hidden="true"]') || getComputedStyle(control).visibility === 'hidden') continue;
      // A map's markers pan past its edges by design, as its tiles do; an off-screen section that
      // is not laid out again until it scrolls into view keeps its old width (see pastTheEdge).
      if (control.closest('.leaflet-map-pane') || control.checkVisibility?.({ contentVisibilityAuto: true }) === false) continue;
      const edges = cutBy(control, box);
      if (!edges) continue;
      const name = (control.textContent || control.getAttribute('aria-label') || control.tagName).trim().slice(0, 30);
      out.push(`"${name}" at ${Math.round(box.left)}..${Math.round(box.right)} cut off by a box at ${Math.round(edges.left)}..${Math.round(edges.right)}`);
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

/**
 * Text fields too narrow to read what is typed: the farmer's message to their officer was a 70px
 * box beside four buttons on a 320px phone. Short fields by design (a number, a code) are not text.
 */
async function crampedTextFields(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('main :is(input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="tel"], input[type="password"], input[type="url"], textarea)')]
      .filter(field => getComputedStyle(field).visibility !== 'hidden' && field.getBoundingClientRect().width >= 2)
      .filter(field => field.getBoundingClientRect().width < 120)
      .map(field => `"${field.getAttribute('placeholder') || field.getAttribute('aria-label') || field.id}" only ${Math.round(field.getBoundingClientRect().width)}px wide`)
      .slice(0, 4)
  );
}

/**
 * Buttons and links in a bar that stays on screen (a fixed or sticky header, the tab bar) on one
 * line each: the public diagnosis page's "Back to home" and its sign-in button wrapped at 360px.
 */
async function wrappedBarLabels(page: Page) {
  return page.evaluate(() => {
    /**
     * The most lines any one piece of text in a control takes. Separate pieces may sit on separate
     * lines by design (initials over a name); one piece broken over two lines is a wrap.
     */
    const textLines = (control: Element) => {
      let most = 0;
      const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = node.textContent?.trim() ? [...range.getClientRects()] : [];
        // Text read out but not shown (sr-only) is a 1px box.
        const tops = new Set(rects.filter(rect => rect.width > 1 && rect.height > 1).map(rect => Math.round(rect.top)));
        most = Math.max(most, tops.size);
      }
      return most;
    };
    return [...document.querySelectorAll('header, nav')]
      .filter(bar => /fixed|sticky/.test(getComputedStyle(bar).position))
      .flatMap(bar => [...bar.querySelectorAll('a, button')])
      .filter(control => control.getBoundingClientRect().width >= 1 && textLines(control) > 1)
      .map(control => `"${(control.textContent ?? '').trim().slice(0, 30)}" wraps`)
      .slice(0, 4);
  });
}

/**
 * Every tab in view and every label whole: a tab row a phone has to scroll sideways hid two of the
 * demo's five examples, and the demo animation's step buttons were cut to "W… C… S… A…".
 */
async function hiddenTabsAndCutLabels(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    for (const tab of document.querySelectorAll('[role="tab"]')) {
      const box = tab.getBoundingClientRect();
      if (box.width > 0 && (box.right > width + 1 || box.left < -1)) out.push(`tab "${(tab.textContent ?? '').trim()}" off-screen`);
    }
    for (const button of document.querySelectorAll<HTMLElement>('main button, [role="tablist"] button')) {
      if (button.getBoundingClientRect().width > 0 && getComputedStyle(button).textOverflow === 'ellipsis' && button.scrollWidth > button.clientWidth + 1) {
        out.push(`"${(button.textContent ?? '').trim()}" cut`);
      }
    }
    return out.slice(0, 4);
  });
}

/**
 * Contrast and tap targets (axe). The floating tab bar and AI button are set aside while axe runs:
 * they cover whatever the page has scrolled under them, which axe would count against those
 * controls. Grey-500 text on the dark theme failed on five screens, and password and slider
 * targets were 16px and 4px.
 */
async function axeFaults(page: Page, rules: string[]) {
  const aside = '[data-testid="mobile-tab-bar"], [data-testid="floating-ai-button"]';
  await page.evaluate(selector => document.querySelectorAll<HTMLElement>(selector).forEach(el => el.style.setProperty('visibility', 'hidden')), aside);
  const { violations } = await new AxeBuilder({ page }).withRules(rules).analyze();
  await page.evaluate(selector => document.querySelectorAll<HTMLElement>(selector).forEach(el => el.style.removeProperty('visibility')), aside);
  return violations.flatMap(v => v.nodes.slice(0, 2).map(node => `${v.id}: ${node.html.replace(/\s+/g, ' ').slice(0, 80)}`));
}

/**
 * At the very end of the page, nothing a person taps lies under the tab bar or the AI button: there
 * is no further scrolling to bring it out. With the AI button raised above the bar (when the tab
 * labels need the whole width) the page's end was 34px too short and its last controls sat under it.
 */
async function underTheBarsAtTheEnd(page: Page) {
  return page.evaluate(async () => {
    const bars = '[data-testid="mobile-tab-bar"], [data-testid="floating-ai-button"]';
    const scroller = [document.querySelector('main'), document.scrollingElement].find(el => el && el.scrollHeight > el.clientHeight + 1);
    // Straight to the end (the page scrolls smoothly otherwise, and would still be on its way).
    scroller?.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const out = [...document.querySelectorAll<HTMLElement>('main a[href], main button, main input, main select, main textarea')]
      .filter(control => !control.closest(bars) && getComputedStyle(control).visibility !== 'hidden')
      .filter(control => {
        // Where a tap on it would land: a bar there means it cannot be tapped (read-out-only
        // 1px controls are left out).
        const box = control.getBoundingClientRect();
        if (box.width < 2 || box.height < 2 || box.bottom < 0 || box.top > window.innerHeight) return false;
        return Boolean(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(bars));
      })
      .map(control => `"${(control.textContent || control.getAttribute('aria-label') || control.getAttribute('placeholder') || control.tagName).trim().slice(0, 30)}" under a bar at the end of the page`);
    scroller?.scrollTo({ top: 0, behavior: 'instant' });
    return out.slice(0, 4);
  });
}

for (const [who, { user, tab, lang = 'en', planCard, paths }] of Object.entries(SCREENS)) {
  test(`@release ${who}: every screen fits a phone's width, with fields big enough not to zoom`, async ({ page }) => {
    test.setTimeout(300_000);
    await mockDemoBackend(page, () => undefined);
    await stubEmptyAppData(page);
    if (user) await signInAs(page, user, tab);
    await page.addInitScript(language => window.localStorage.setItem('preferred_language', language), lang);
    const problems: string[] = [];
    for (const path of paths) {
      await page.setViewportSize({ width: 360, height: 780 });
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await screenReady(page, path, Boolean(user), planCard);
      // A screen showing its error page would pass without being checked.
      expect(await page.getByText('Something went wrong').count(), `${path} shows its error page`).toBe(0);
      // Named buttons and links too: on phones the knowledge search button hid its only text.
      const axe = await axeFaults(page, ['color-contrast', 'target-size', 'button-name', 'link-name']);
      if (axe.length) problems.push(`${path}: ${axe.join('; ')}`);
      for (const width of [320, 360]) {
        await page.setViewportSize({ width, height: 780 });
        await page.waitForTimeout(250);
        const faults = [
          ...(await pastTheEdge(page)),
          ...(await cutByAClippingBox(page)),
          ...(await smallFields(page)),
          ...(await crampedTextFields(page)),
          ...(await wrappedBarLabels(page)),
          ...(await hiddenTabsAndCutLabels(page)),
          ...(await underTheBarsAtTheEnd(page)),
        ];
        if (faults.length) problems.push(`${path} at ${width}px: ${faults.join('; ')}`);
      }
    }
    // Contrast and targets once more in dark mode (the public pages are dark already).
    if (user) {
      for (const path of paths) {
        await page.goto(`${path}?theme=dark`, { waitUntil: 'domcontentloaded' });
        await screenReady(page, path, true, planCard);
        const faults = await axeFaults(page, ['color-contrast']);
        if (faults.length) problems.push(`${path} in dark mode: ${faults.join('; ')}`);
      }
    }
    expect(problems).toEqual([]);
  });
}
