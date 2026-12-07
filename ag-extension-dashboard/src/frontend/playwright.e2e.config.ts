import { defineConfig, devices } from '@playwright/test';

/**
 * Real-backend E2E.
 *
 * Unlike `playwright.config.ts` (Vite only, every `/api` call mocked) and
 * `playwright.live.config.ts` (an already-deployed URL), this config starts the
 * Express backend and Vite together and points the dev proxy at the backend, so
 * specs exercise the real routes, database and auth cookies.
 *
 * Prerequisites:
 *   docker compose up -d app-db          # or any Postgres on DATABASE_URL
 *   cd ../../src/backend && npm run migrate:deploy
 *
 * The global setup resets and re-seeds the real-world fixtures before each run
 * (`npm run seed:realworld -- --reset`); E2E_SKIP_RESEED=1 skips it.
 *
 * Then, from `src/frontend`:
 *   npm run test:e2e:real
 */
const FRONTEND_URL = 'http://127.0.0.1:5173';
const BACKEND_URL = process.env.E2E_BACKEND_URL ?? 'http://127.0.0.1:3001';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:7501/ag_extension';
/**
 * E2E_STAND_IN_AI=1 (CI sets it) starts scripts/stand-in-ai.cjs, a fixed-reply AI on Ollama's port, so
 * the tests of what the AI may say check the backend's answer path instead of ending at "the AI did
 * not answer". Without it the backend has no AI, as before.
 */
const STAND_IN_AI = process.env.E2E_STAND_IN_AI === '1';
const STAND_IN_AI_URL = 'http://127.0.0.1:11434';
const standInAi = STAND_IN_AI
  ? [{ command: 'node ../../../scripts/stand-in-ai.cjs 11434', url: `${STAND_IN_AI_URL}/api/tags`, reuseExistingServer: false, timeout: 30 * 1000 }]
  : [];

/**
 * E2E_STAND_IN_SCANNER=1 (CI sets it) starts scripts/stand-in-scanner.cjs, a clamd stand-in the tests
 * can take down and bring back, so uploads go through the real virus-scan path, and an upload accepted
 * while the scanner is down is flagged and scanned later. Without it the backend has no scanner.
 */
const STAND_IN_SCANNER = process.env.E2E_STAND_IN_SCANNER === '1';
const standInScanner = STAND_IN_SCANNER
  ? [{ command: 'node ../../../scripts/stand-in-scanner.cjs 3310 3311', url: 'http://127.0.0.1:3311/state', reuseExistingServer: false, timeout: 30 * 1000 }]
  : [];

/**
 * E2E_STAND_IN_FAOSTAT=1 (CI sets it) starts scripts/stand-in-faostat.cjs, which answers FAOSTAT's
 * data API with invented test prices, so the publisher-rights story can show producer prices appear
 * and disappear without calling FAO. Without it the backend would call FAO itself.
 */
const STAND_IN_FAOSTAT = process.env.E2E_STAND_IN_FAOSTAT === '1';
const standInFaostat = STAND_IN_FAOSTAT
  ? [{ command: 'node ../../../scripts/stand-in-faostat.cjs 3320', url: 'http://127.0.0.1:3320/requests', reuseExistingServer: false, timeout: 30 * 1000 }]
  : [];

export default defineConfig({
  testDir: './tests-e2e',
  /* Reset and re-seed the real-world fixtures, so every run starts from the same data. */
  globalSetup: './tests-e2e/global-setup.ts',
  /* The specs share one seeded database and one backend; parallel writers would race. */
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 120 * 1000,
  expect: { timeout: 30 * 1000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: FRONTEND_URL,
    trace: 'on-first-retry',
    video: 'off',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: /tests-e2e\/phone\//,
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: process.env.PLAYWRIGHT_EXECUTABLE_PATH
          ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
          : undefined,
      },
    },
    /* The phone checks (tests-e2e/phone) in the two browsers farmers and officers use. */
    {
      name: 'mobile-chrome',
      testMatch: /tests-e2e\/phone\/.*\.spec\.ts/,
      use: {
        ...devices['Pixel 7'],
        launchOptions: process.env.PLAYWRIGHT_EXECUTABLE_PATH
          ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
          : undefined,
      },
    },
    {
      name: 'mobile-firefox',
      testMatch: /tests-e2e\/phone\/.*\.spec\.ts/,
      // Firefox has no mobile emulation mode in Playwright: a phone-sized, touch, high-density
      // window with the Android Firefox user agent is the closest match.
      use: {
        browserName: 'firefox',
        viewport: { width: 412, height: 915 },
        deviceScaleFactor: 2,
        hasTouch: true,
        userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:128.0) Gecko/128.0 Firefox/128.0',
      },
    },
  ],
  webServer: [
    ...standInAi,
    ...standInScanner,
    ...standInFaostat,
    {
      command: 'npm run dev',
      cwd: '../backend',
      url: `${BACKEND_URL}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 180 * 1000,
      env: {
        DATABASE_URL,
        // `src/index.ts` only calls bootstrap() when NODE_ENV !== 'test', and the
        // default port is 3000. Listen on 3001 here so the health gate and the
        // Vite proxy agree with the compose convention.
        PORT: '3001',
        // Decision cases are off on deployed sites until enabled there; the tests use them.
        DECISION_CASES_ENABLED: 'true',
        ...(STAND_IN_AI ? { OLLAMA_HOST: STAND_IN_AI_URL } : {}),
        // Accepted while the scanner is down, as the deployed sites are configured, and scanned later.
        ...(STAND_IN_SCANNER ? { CLAMD_HOST: '127.0.0.1', CLAMD_PORT: '3310', CLAMD_FAIL_OPEN: 'true', CLAMD_TIMEOUT_MS: '5000' } : {}),
        ...(STAND_IN_FAOSTAT ? { FAOSTAT_API_BASE_URL: 'http://127.0.0.1:3320/faostat/api/v1/en/data' } : {}),
      },
    },
    {
      command: 'npm run dev -- --host 127.0.0.1',
      url: FRONTEND_URL,
      reuseExistingServer: !process.env.CI,
      timeout: 180 * 1000,
      env: {
        // The compose default (`http://backend:3001`) does not resolve on the host.
        VITE_API_PROXY_TARGET: BACKEND_URL,
      },
    },
  ],
});
