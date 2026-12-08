import { expect, test } from '@playwright/test';
import { SEEDED } from './helpers/auth';
import { JOURNEY, apiAs, openMenu, signedIn } from './helpers/journey';

/**
 * An officer follows one farm problem as a case: opens it from the farmer's page, records what was
 * checked, sees what to check next change, gives advice, and closes it with a reason. Every step is
 * kept in order. An officer from another region cannot open it.
 */
test('an officer opens a problem case for a farmer, records each step, and closes it', async ({ browser, request }) => {
  const problem = `Yellow leaves spreading from the field edge (${Date.now()})`;
  const { context, page } = await signedIn(browser, SEEDED.officerNakuru);
  await openMenu(page, 'Farmers');
  await page.getByText(JOURNEY.farmer.name, { exact: true }).first().click();

  const section = page.getByRole('region', { name: 'Problem cases' });
  await section.getByRole('button', { name: 'Open a case' }).click();
  const openForm = section.getByRole('form', { name: 'Open a case' });
  await openForm.getByLabel('Crop').fill('maize');
  await openForm.getByLabel('What is wrong').fill(problem);
  await openForm.getByRole('button', { name: 'Open case' }).click();

  const item = section.getByRole('listitem').filter({ hasText: problem });
  await expect(item.getByRole('button', { name: new RegExp(`maize: ${problem.replace(/[()]/g, '\\$&')}`) })).toHaveAttribute('aria-expanded', 'true');
  const timeline = item.getByRole('list', { name: 'What happened' });
  await expect(timeline).toContainText('Case opened: maize');
  const checks = item.getByRole('list', { name: 'What to check next' });
  await expect(checks).toContainText('Take clear field photos');

  // Photos taken: that check leaves the list of what to check next.
  const step = item.getByRole('form', { name: 'Add a step' });
  await step.getByLabel('What was checked').selectOption('field_photo');
  await step.getByLabel('What you found or did').fill('Photos of six plants: yellowing starts at the lower leaves.');
  await step.getByRole('button', { name: 'Save step' }).click();
  await expect(timeline).toContainText('Photos of six plants');
  await expect(checks).not.toContainText('Take clear field photos');

  await step.getByLabel('Step', { exact: true }).selectOption('advice');
  await step.getByLabel('What you found or did').fill('Advised a soil test before any fertiliser.');
  await step.getByRole('button', { name: 'Save step' }).click();
  await expect(item.getByRole('button', { expanded: true })).toContainText('Advice given');

  // Another region's officer cannot read it.
  const cases = (await (await (await apiAs(request, SEEDED.officerNakuru)).get(`/api/v1/decision-cases/farmers/${JOURNEY.farmer.id}`)).json()) as { data: Array<{ id: string; problem: string }> };
  const opened = cases.data.find(c => c.problem === problem)!;
  expect((await (await apiAs(request, SEEDED.officerMzuzu)).get(`/api/v1/decision-cases/cases/${opened.id}`)).status()).toBe(404);

  const close = item.getByRole('form', { name: 'Close without an outcome' });
  await close.getByLabel('Why it is closed without an outcome').fill('The farmer replanted the field.');
  await close.getByRole('button', { name: 'Close without an outcome' }).click();
  await expect(item.getByText('This case is closed. Its steps are kept as they were.')).toBeVisible();
  await expect(timeline).toContainText('Case abandoned: The farmer replanted the field.');
  await expect(item.getByRole('form', { name: 'Add a step' })).toHaveCount(0);
  await context.close();
});
