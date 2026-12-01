import { test, expect, type Page } from '@playwright/test';
import { SEEDED, SEEDED_PASSWORD } from '../helpers/auth';
import { FARMER_CHAT_MENU } from '../helpers/journey';

/**
 * The main flows worked with the keyboard alone: Tab reaches every control in a sensible order,
 * each shows where focus is and has a name, signing in needs no mouse, the skip link jumps to the
 * content, and a menu item opens with Enter. A screen-reader pass still needs a person
 * (docs/ACCESSIBILITY.md).
 */

interface Focused { tag: string; name: string; visible: boolean; indicator: boolean; label: string }

/** What has focus now: its name, whether it shows, and whether focus is drawn on it. */
async function focused(page: Page): Promise<Focused | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const labelledBy = el.getAttribute('aria-labelledby');
    const name = (el.getAttribute('aria-label')
      ?? (labelledBy ? labelledBy.split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' ') : null)
      ?? (el as HTMLInputElement).labels?.[0]?.textContent
      ?? el.getAttribute('title')
      ?? el.getAttribute('placeholder')
      ?? el.textContent ?? '').trim();
    const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
    const ring = style.boxShadow !== 'none' && style.boxShadow !== '';
    return {
      tag: el.tagName.toLowerCase(),
      name,
      visible: rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden',
      indicator: outline || ring,
      label: `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} "${name.slice(0, 40)}"`,
    };
  });
}

/** Tab through up to `steps` controls; every one must show, show focus and have a name. */
async function tabThrough(page: Page, steps: number): Promise<Focused[]> {
  const seen: Focused[] = [];
  const problems: string[] = [];
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press('Tab');
    const now = await focused(page);
    if (!now) break;
    if (seen.length && seen[0].label === now.label) break;
    seen.push(now);
    if (!now.visible) problems.push(`${now.label}: has focus but cannot be seen`);
    else if (!now.indicator) problems.push(`${now.label}: shows no focus outline or ring`);
    if (!now.name) problems.push(`${now.label}: has no name`);
  }
  expect(problems, problems.join('\n')).toEqual([]);
  return seen;
}

/** Press Tab until the element matching `selector` has focus. */
async function tabTo(page: Page, selector: string, limit = 40): Promise<void> {
  for (let i = 0; i < limit; i++) {
    if (await page.locator(selector).evaluate(el => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${selector}`);
}

test('the landing page can be worked from the keyboard, and leads to sign-in', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  const controls = await tabThrough(page, 30);
  expect(controls.length, 'Tab reaches the page’s controls').toBeGreaterThan(5);
  // Sign in is a button in the bar (from 640px wide); Enter on it opens the sign-in page.
  const signIn = page.getByRole('button', { name: /^Sign in$/ }).first();
  await signIn.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/login/);
});

test('signing in needs no mouse', async ({ page }) => {
  await page.goto('/login');
  await page.locator('#login-email').waitFor();
  await tabThrough(page, 12);
  await page.locator('body').focus();
  await tabTo(page, '#login-email');
  await page.keyboard.type(SEEDED.officerNakuru);
  await tabTo(page, '#login-password', 4);
  await page.keyboard.type(SEEDED_PASSWORD);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 60_000 });

  // The skip link comes before the header and menu, and moves past them.
  await page.getByRole('navigation').first().getByRole('button').first().waitFor({ timeout: 30_000 });
  await page.locator('body').focus();
  await tabTo(page, 'a[href="#main-content"]', 4);
  const skip = await focused(page);
  expect(skip?.name).toBe('Skip to main content');
  expect(skip?.visible && skip.indicator, 'the skip link shows when it has focus').toBe(true);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#main-content$/);

  // The header and menu: each control shows focus and has a name.
  await page.locator('body').focus();
  await tabThrough(page, 25);

  // A menu item opens with Enter.
  const chat = page.getByRole('navigation').first().getByRole('button', { name: FARMER_CHAT_MENU }).first();
  if (!(await chat.isVisible())) {
    const collapsed = page.getByRole('navigation').first().locator('button[aria-expanded="false"]');
    while (!(await chat.isVisible()) && (await collapsed.count()) > 0) {
      await collapsed.first().focus();
      await page.keyboard.press('Enter');
    }
  }
  await chat.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /Mary Njeri/ }).first()).toBeVisible();
});
