import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_SYSTEM_ADMIN, apiAs, openMenu, signedIn } from '../helpers/journey';
import { FAOSTAT_STAND_IN, STAND_IN_FAOSTAT } from '../menus/menuStories';

/**
 * FAO's statistical terms do not allow its data in a paid service without FAO's written permission,
 * so the platform shows no producer prices until an administrator records that permission on the
 * Data sources page. Recording it brings the prices to the public landing card; revoking it takes
 * them away again. CI runs a stand-in for FAOSTAT's API with invented test prices (maize 300 USD a
 * tonne, so 27.00 a 90 kg bag), so nothing here calls FAO.
 */
const FAOSTAT = 'FAO corporate statistical databases / FAOSTAT';
const PAID_SERVICE = 'Show in the paid service';

interface LandingPrices { dataStatus: 'live' | 'unavailable'; prices: Array<{ cropCode: string; usdPerTonne: number; usdPerBag90kg: number }> }

async function landingPrices(request: APIRequestContext): Promise<LandingPrices> {
  const response = await request.get('/api/public/market-prices?country=Kenya');
  expect(response.status()).toBe(200);
  return ((await response.json()) as { data: LandingPrices }).data;
}

/** How often the backend has asked the FAOSTAT stand-in for producer prices. */
async function faostatAsked(): Promise<number> {
  return ((await (await fetch(`${FAOSTAT_STAND_IN}/requests`)).json()) as { PP: number }).PP;
}

async function landingCard(page: Page) {
  await page.goto('/');
  const card = page.getByTestId('market-price-card');
  await card.scrollIntoViewIfNeeded();
  return card;
}

test('an administrator records FAO’s permission for producer prices, the landing page shows them, and revoking it takes them away', async ({ browser, request }) => {
  test.skip(!STAND_IN_FAOSTAT, 'needs the FAOSTAT stand-in the CI run starts');
  const visitor = await browser.newContext();
  const landing = await visitor.newPage();
  const { context, page } = await signedIn(browser, E2E_SYSTEM_ADMIN.email, E2E_SYSTEM_ADMIN.password());
  const admin = await apiAs(request, E2E_SYSTEM_ADMIN.email, E2E_SYSTEM_ADMIN.password());
  try {
    // Without a recorded permission: no prices, and FAOSTAT is not even asked.
    const askedBefore = await faostatAsked();
    expect(await landingPrices(request)).toMatchObject({ dataStatus: 'unavailable', prices: [] });
    const sample = await landingCard(landing);
    await expect(sample).toContainText('Illustrative demo data');
    expect(await faostatAsked()).toBe(askedBefore);

    // The administrator finds Data sources in the System menu.
    await openMenu(page, 'System');
    await page.getByRole('tablist', { name: 'System' }).getByRole('tab', { name: 'Data sources' }).click();
    await expect(page).toHaveURL(/\/data-sources$/);
    const source = page.getByRole('region', { name: FAOSTAT });
    await expect(source.getByText(`${PAID_SERVICE}: not allowed`)).toBeVisible();

    // Records FAO's written permission for this exact product and use.
    await source.getByRole('button', { name: 'Record rights' }).click();
    const form = source.getByRole('form', { name: `Record rights for ${FAOSTAT}` });
    await form.getByLabel('Product and version').fill('Producer prices (PP), annual, USD per tonne');
    await form.getByLabel("The publisher's permission (link)").fill('https://example.org/test/fao-written-permission');
    await form.getByRole('checkbox', { name: "I have checked the publisher's terms for this exact product" }).check();
    await form.getByRole('checkbox', { name: PAID_SERVICE }).check();
    await form.getByLabel('What you checked').fill('Test record: FAO written permission for national producer prices on the public card.');
    await form.getByRole('button', { name: 'Record rights' }).click();
    await expect(page.getByRole('status')).toHaveText(`Rights recorded for ${FAOSTAT}.`);
    await expect(source.getByText(`${PAID_SERVICE}: allowed`)).toBeVisible();
    await expect(source.getByText(/Recorded rights: Producer prices \(PP\), annual, USD per tonne, reviewed .*In force\./)).toBeVisible();

    // The landing card now quotes the producer prices, with FAOSTAT's credit.
    await expect.poll(async () => (await landingPrices(request)).dataStatus, { timeout: 30_000 }).toBe('live');
    const live = await landingPrices(request);
    expect(live.prices.find(price => price.cropCode === '0112')).toMatchObject({ usdPerTonne: 300, usdPerBag90kg: 27 });
    expect(await faostatAsked()).toBeGreaterThan(askedBefore);
    const priced = await landingCard(landing);
    await expect(priced).toContainText('Maize');
    await expect(priced).toContainText('$27.00');
    await expect(priced).toContainText('FAOSTAT');
    await expect(priced).not.toContainText('Illustrative demo data');

    // Revoking the permission takes a second, explicit click, and the prices go at once.
    await source.getByRole('button', { name: 'Revoke', exact: true }).click();
    await source.getByRole('button', { name: 'Revoke rights' }).click();
    await expect(page.getByRole('status')).toHaveText('Rights revoked. Uses that relied on them have stopped.');
    await expect(source.getByText(`${PAID_SERVICE}: not allowed`)).toBeVisible();
    await expect(source.getByText(/Recorded rights: .*Revoked\./)).toBeVisible();
    expect(await landingPrices(request)).toMatchObject({ dataStatus: 'unavailable', prices: [] });
    const withdrawn = await landingCard(landing);
    await expect(withdrawn).toContainText('Illustrative demo data');
    await expect(withdrawn).not.toContainText('$27.00');
  } finally {
    // Leave no permission in force for the specs that follow, whatever happened above.
    await admin.post('/api/v1/data-source-policies/policies/faostat/revoke', {});
    await visitor.close();
    await context.close();
  }
});
