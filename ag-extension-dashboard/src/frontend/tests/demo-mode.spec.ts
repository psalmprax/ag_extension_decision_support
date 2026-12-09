import { test, expect } from '@playwright/test';
import { containsDemoId } from '../src/demo/demoIds';
import { loginAsDemo, mockDemoBackend } from './helpers/app';

/**
 * Demo-session e2e guarantee: once a user is in demo mode, synthetic demo ids
 * (demo-farmer-1, field-demo-1, …) must never appear in an outbound request.
 *
 * The Vite dev server has no backend, so the demo login + profile endpoints
 * are mocked and every other /api call is fulfilled with a benign envelope so
 * background pollers don't error-loop. The assertion checks the actual network
 * traffic: any URL carrying a demo id would have been observed here.
 */
test.describe('Demo mode network isolation', () => {
  test.setTimeout(180_000);

  test('demo login renders demo data and never sends demo-id requests to the network', async ({
    page,
  }) => {
    const requests: string[] = [];
    await mockDemoBackend(page, url => requests.push(url));
    await loginAsDemo(page);

    // Positive control #1 — the dashboard is driven by demo data, not the API:
    // the first demo farmer is rendered client-side.
    await expect(page.getByText('Emmanuel Mwangi').first()).toBeVisible({ timeout: 15000 });

    // Crops & Fields (the original leak site) is not part of the demo: it shows the
    // locked card and loads nothing.
    await page.goto('/fields');
    await expect(page.getByText('Not included in your account yet').first()).toBeVisible({
      timeout: 15000,
    });

    // Let background pollers (unread-count, push subscription, socket retries) settle.
    await page.waitForTimeout(1500);

    // The guarantee: no request carrying a demo id ever reached the network.
    const demoIdRequests = requests.filter(url => containsDemoId(url));
    expect(demoIdRequests, `demo-id requests hit the network: ${JSON.stringify(demoIdRequests)}`).toEqual([]);
  });

  test('the demo can browse the Knowledge guides, but asking the AI is locked and nothing is sent', async ({
    page,
  }) => {
    const requests: string[] = [];
    await mockDemoBackend(page, url => requests.push(url));
    await loginAsDemo(page);

    await page.goto('/knowledge');
    await expect(page.getByRole('heading', { name: 'Knowledge', exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Asking the AI is not included in this account')).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('link', { name: 'Ask us for access' })).toHaveAttribute('href', /^mailto:info@gpfed\.com/);
    await expect(page.getByRole('searchbox', { name: 'Search the guides' })).toHaveCount(0);
    // No box to type in, so nothing may say to type a question above.
    await expect(page.getByText('Type a question above', { exact: false })).toHaveCount(0);
    await page.getByRole('button', { name: /Document library/ }).first().click();

    await page.waitForTimeout(1000);
    expect(requests.some(url => new URL(url).pathname.endsWith('/knowledge/ask'))).toBe(false);
    expect(requests.filter(url => containsDemoId(url))).toEqual([]);
  });
});
