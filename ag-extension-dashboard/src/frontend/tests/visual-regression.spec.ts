import { test, expect } from '@playwright/test';

test.describe('@release multi-viewport layout & visual stability gates', () => {
  const viewports = [
    { name: 'Compact Mobile (320px)', width: 320, height: 568 },
    { name: 'Standard Mobile (375px)', width: 375, height: 667 },
    { name: 'Tablet (768px)', width: 768, height: 1024 },
    { name: 'Desktop (1440px)', width: 1440, height: 900 },
  ];

  for (const vp of viewports) {
    test(`landing page renders without horizontal overflow on ${vp.name}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/', { waitUntil: 'domcontentloaded' });

      // Verify main container is visible
      await expect(page.locator('main')).toBeVisible();

      // Ensure no horizontal scrollbar overflow
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1); // 1px rounding tolerance
    });

    test(`login view layout is stable on ${vp.name}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/login', { waitUntil: 'domcontentloaded' });

      const emailInput = page.getByLabel(/email/i);
      await expect(emailInput).toBeVisible();

      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1);
    });
  }

  test('reduced motion disables ambient animation on mobile landing', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // Hero copy must still render (parallax off, content static)
    await expect(page.locator('main')).toBeVisible();

    // The ambient mesh orbs were removed in the design pass: none may come back.
    await expect(page.locator('.mesh-orb-1, .mesh-orb-2, .mesh-orb-3')).toHaveCount(0);

    // The hero backdrop is decorative (alt=""), and a phone loads its 640px copy whatever its
    // pixel density (DecorativePhoto), not the 1920px photo.
    const heroImg = page.locator('img[src="/images/landing/officer-farmer-hero.webp"]').first();
    await expect(heroImg).toBeAttached();
    await expect(heroImg).toHaveAttribute('alt', '');
    await expect(heroImg).toHaveAttribute('srcset', /officer-farmer-hero-640\.webp 640w/);
    await expect.poll(() => heroImg.evaluate(img => (img as HTMLImageElement).currentSrc)).toContain('officer-farmer-hero-640.webp');
  });
});
