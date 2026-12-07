import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { apiAs } from '../helpers/journey';

/** JSON `data` from an API call as one account, asserting it succeeded. */
export async function apiData<T>(request: APIRequestContext, email: string, path: string): Promise<T> {
  const api = await apiAs(request, email);
  const response = await api.get(path);
  expect(response.ok(), `${path} → ${response.status()}`).toBeTruthy();
  return (await response.json()).data as T;
}

/** The value shown in a stat tile, found by its label. */
export function statTile(page: Page, label: string | RegExp) {
  return page.getByRole('group', { name: label });
}

/** Text that only an AI answer that never reached the AI would show. */
export const CANNED_AI = /fertili[sz]er rate|apply \d+(\.\d+)?\s*(kg|l|t)\/ha|consult your local agronomist for best results/i;

/** The honest message when the AI is down, which is acceptable instead of an answer. */
export const AI_UNAVAILABLE = /not available right now|could not answer|try again later/i;

/**
 * CI runs the backend against a stand-in AI (scripts/stand-in-ai.cjs, see playwright.e2e.config.ts):
 * there the AI always answers, so "it did not answer" is a failure, not an acceptable outcome.
 */
/** The stand-in virus scanner runs (CI): its control port takes it down and brings it back. */
export const STAND_IN_SCANNER = process.env.E2E_STAND_IN_SCANNER === '1';
export const SCANNER_CONTROL = 'http://127.0.0.1:3311';

/** The FAOSTAT stand-in runs (CI): invented test producer prices, and a count of the requests it got. */
export const STAND_IN_FAOSTAT = process.env.E2E_STAND_IN_FAOSTAT === '1';
export const FAOSTAT_STAND_IN = 'http://127.0.0.1:3320';

export const STAND_IN_AI = process.env.E2E_STAND_IN_AI === '1';
